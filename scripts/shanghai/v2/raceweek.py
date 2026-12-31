"""Race-week things beside the track, each a whole object from every side: the two-faced video wall, generator truck, forklift, recovery loader, toilet cabins, marshals' huts, sunshades, a camera crane.
Called by buildings.py; one material for all of them (a small sheet of plain colours) plus the video picture. Places in true metres; sizes from the 2024 helicopter shots and the usual size of such things."""

import numpy as np

PAL = {
    "screenback": (30, 37, 55),
    "white": (232, 233, 230),
    "offwhite": (206, 207, 202),
    "grey": (128, 132, 134),
    "dark": (38, 40, 43),
    "black": (17, 18, 20),
    "tyre": (26, 26, 27),
    "glass": (28, 38, 46),
    "blue": (28, 86, 160),
    "toilet": (40, 104, 178),
    "orange": (226, 92, 24),
    "yellow": (236, 176, 28),
    "red": (196, 34, 30),
    "steel": (150, 155, 158),
    "teal": (54, 128, 118),
    "silver": (176, 180, 183),
    "wood": (156, 124, 86),
    "lamp": (240, 200, 120),
    "navy": (24, 34, 74),
    "cream": (222, 214, 194),
    "green": (24, 104, 66),
    "maroon": (128, 26, 40),
    "tarp": (52, 190, 132),
    "pale": (196, 212, 218),
    "rust": (92, 58, 42),
    "canvas": (170, 141, 104),
    "lblue": (138, 158, 190),
    "siding": (156, 162, 175),
}
KEYS = list(PAL)
GRID = 6
assert len(KEYS) <= GRID**2


def tex_palette(png, Image):
    n = 32
    im = Image.new("RGB", (GRID * n, GRID * n))
    for i, k in enumerate(KEYS):
        im.paste(PAL[k], ((i % GRID) * n, (i // GRID) * n, (i % GRID + 1) * n, (i // GRID + 1) * n))
    return png(im)


def tex_race(png, Image, ImageDraw):
    """the video wall's picture: a view of our own track with a running order beside it (numbers only)"""
    from pathlib import Path

    f = Path(__file__).resolve().parent / "parts/tv_race.jpg"
    W, H = 768, 432
    im = Image.new("RGB", (W, H), (30, 36, 44))
    d = ImageDraw.Draw(im)
    if f.exists():
        q = Image.open(f).convert("RGB")
        im.paste(q.resize((W, H), Image.LANCZOS))
    d.rectangle((14, 14, 112, H - 14), fill=(16, 18, 24))
    d.rectangle((14, 14, 112, 40), fill=(206, 32, 34))
    r = np.random.default_rng(3)
    for i in range(20):
        y = 46 + i * 18.2
        d.rectangle((20, y, 34, y + 13), fill=(228, 230, 232))
        d.rectangle((40, y, 43, y + 13), fill=tuple(int(v) for v in r.integers(40, 240, 3)))
        d.rectangle((49, y + 3, 49 + int(r.integers(22, 34)), y + 10), fill=(206, 210, 214))
        d.rectangle((88, y + 4, 106, y + 9), fill=(120, 126, 134))
    return png(im)


def cell(k):
    i = KEYS.index(k)
    return ((i % GRID + 0.5) / GRID, (i // GRID + 0.5) / GRID)


class Obj:
    """one object in its own axes: x forward, y left, z up from the ground at its middle; `deg` = heading in true metres"""

    def __init__(s, B, m, c, deg, z=0.0):
        s.m = m
        a = B.local(np.array([c], float))[0]
        h = np.radians(deg)
        b = B.local(np.array([[c[0] + np.cos(h), c[1] + np.sin(h)]]))[0]
        s.t = (b - a) / np.linalg.norm(b - a)
        s.n = np.array([-s.t[1], s.t[0]])
        s.a = a
        s.g = B.ground(*a) + z

    def P(s, q):
        q = np.atleast_2d(np.asarray(q, float))
        xy = s.a + q[:, :1] * s.t + q[:, 1:2] * s.n
        return np.c_[xy, q[:, 2] + s.g]

    def face(s, col, pts, mid, key="brw", uv=None):
        """a flat face, turned to look away from `mid`"""
        Q = s.P(pts)
        M_ = s.P(mid)[0]
        n = np.zeros(3)
        for a, b in zip(Q, np.roll(Q, -1, 0)):
            n += np.cross(a - Q[0], b - Q[0])
        n /= np.linalg.norm(n) + 1e-12
        if n @ (Q.mean(0) - M_) < 0:
            Q, n = Q[::-1], -n
            uv = uv[::-1] if uv is not None else None
        U = [cell(col)] * len(Q) if uv is None else uv
        s.m.add(key, Q, np.repeat(n[None], len(Q), 0), U, [[0, i, i + 1] for i in range(1, len(Q) - 1)])

    def box(s, col, x0, x1, y0, y1, z0, z1, bottom=False, top=None):
        c = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
        F = [
            [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)],
            [(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)],
            [(x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1)],
            [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)],
        ]
        for f in F:
            s.face(col, f, c)
        s.face(top or col, [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], c)
        if bottom:
            s.face(col, [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)], c)

    def side(s, col, prof, y0, y1, edge=None):
        """a convex side view (x, z) pushed across from y0 to y1"""
        q = np.array(prof, float)
        c = (*[q[:, 0].mean()], (y0 + y1) / 2, q[:, 1].mean())
        for y in (y0, y1):
            s.face(col, [(x, y, z) for x, z in q], c)
        for a, b in zip(q, np.roll(q, -1, 0)):
            s.face(edge or col, [(a[0], y0, a[1]), (b[0], y0, b[1]), (b[0], y1, b[1]), (a[0], y1, a[1])], c)

    def beam(s, col, p, q, w, h=None):
        """a square bar from p to q"""
        p, q = np.array(p, float), np.array(q, float)
        h = h or w
        d = (q - p) / np.linalg.norm(q - p)
        u = np.cross(d, (0, 0, 1.0))
        u = np.array([0, 1.0, 0]) if np.linalg.norm(u) < 1e-6 else u / np.linalg.norm(u)
        v = np.cross(u, d)
        c = (p + q) / 2
        r = [u * w / 2 * i + v * h / 2 * j for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        for a, b in zip(r, r[1:] + r[:1]):
            s.face(col, [p + a, q + a, q + b, p + b], c)
        s.face(col, [p + a for a in r], c)
        s.face(col, [q + a for a in r], c)

    def wheel(s, x, y, r, w, n=16):
        """tyre and rim, its axle across; y = its middle"""
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)
        c = (x, y, r)
        for i in range(n):
            p, q = a[i], a[(i + 1) % n]
            R = lambda k, f, yy: (x + r * f * np.cos(k), yy, r + r * f * np.sin(k))
            s.face("tyre", [R(p, 1, y - w / 2), R(q, 1, y - w / 2), R(q, 1, y + w / 2), R(p, 1, y + w / 2)], c)
        for yy, o in ((y - w / 2, -1), (y + w / 2, 1)):
            s.face("tyre", [(x + r * np.cos(k), yy, r + r * np.sin(k)) for k in a], c)
            s.face("offwhite", [(x + r * 0.56 * np.cos(k), yy + o * 0.012, r + r * 0.56 * np.sin(k)) for k in a[::2]], c)
            s.face("dark", [(x + r * 0.2 * np.cos(k), yy + o * 0.024, r + r * 0.2 * np.sin(k)) for k in a[::4]], c)


def toilet(o, col="toilet"):
    o.box("dark", -0.56, 0.56, -0.56, 0.56, 0, 0.14)
    o.box(col, -0.55, 0.55, -0.55, 0.55, 0.14, 2.08)
    o.side("white", [(-0.6, 2.08), (0.6, 2.08), (0.44, 2.32), (-0.44, 2.32)], -0.6, 0.6)
    o.box("white", 0.551, 0.575, -0.40, 0.40, 0.24, 1.96)
    o.box(col, 0.576, 0.59, -0.34, 0.34, 0.30, 1.90)
    o.box("dark", 0.59, 0.62, 0.22, 0.30, 1.0, 1.12)
    for y in (-0.552, 0.552):
        [o.box("dark", x - 0.13, x + 0.13, *sorted((y, y * 1.012)), 1.78, 1.84) for x in (-0.25, 0.25)]


def gen_truck(o):
    """a broadcaster's generator truck: white cab, box body white over blue, 8.6 m"""
    o.box("dark", -4.1, 3.9, -0.45, 0.45, 0.62, 0.92)
    o.side("white", [(2.35, 0.55), (4.28, 0.55), (4.30, 1.25), (4.02, 2.62), (3.75, 2.78), (2.35, 2.78)], -1.12, 1.12)
    o.face("glass", [(4.302, -1.0, 1.38), (4.302, 1.0, 1.38), (4.055, 0.96, 2.50), (4.055, -0.96, 2.50)], (3, 0, 1.5))
    o.box("dark", 4.28, 4.36, -1.12, 1.12, 0.50, 0.84)
    [o.box("lamp", 4.30, 4.375, *q, 0.90, 1.10) for q in ((-1.02, -0.68), (0.68, 1.02))]
    for y, k in ((-1.13, -1), (1.13, 1)):
        o.face("glass", [(2.75, y, 1.50), (3.98, y, 1.50), (3.86, y, 2.42), (2.75, y, 2.42)], (3, 0, 1.5))
        o.box("dark", 3.92, 4.10, *sorted((y, y + k * 0.26)), 1.75, 2.35)
    x0, x1 = -4.15, 2.15
    o.box("offwhite", x0, x1, -1.22, 1.22, 0.92, 3.10, bottom=True)
    o.box("blue", x0 - 0.012, x1 + 0.012, -1.235, 1.235, 0.95, 1.62)
    for y, k in ((-1.24, -1), (1.24, 1)):
        [o.box("grey", a, a + 1.0, *sorted((y, y + k * 0.02)), 1.95, 2.70) for a in (-3.6, -2.2, -0.2)]
    o.box("dark", -2.9, -1.4, -0.8, 0.8, 3.10, 3.22)
    o.box("offwhite", 0.6, 1.7, -0.75, 0.75, 3.10, 3.34)
    o.box("dark", -0.9, 1.1, -1.15, -0.55, 0.42, 0.85)
    o.box("dark", -0.9, 1.1, 0.55, 1.15, 0.42, 0.85)
    for x in (3.25, -2.55):
        [o.wheel(x, y, 0.50, 0.32 if x > 0 else 0.52) for y in (-0.98, 0.98)]
    o.box("red", x0 - 0.03, x0 - 0.012, -1.15, -0.85, 1.0, 1.25)
    o.box("red", x0 - 0.03, x0 - 0.012, 0.85, 1.15, 1.0, 1.25)


def forklift(o):
    o.side("orange", [(-1.25, 0.32), (0.80, 0.32), (0.92, 0.80), (0.35, 1.02), (-0.95, 1.10), (-1.28, 0.85)], -0.58, 0.58)
    o.side("dark", [(-1.36, 0.30), (-1.0, 0.30), (-1.0, 1.0), (-1.33, 0.92)], -0.52, 0.52)
    o.box("black", -0.62, -0.10, -0.26, 0.26, 1.08, 1.22)
    o.box("black", -0.72, -0.60, -0.26, 0.26, 1.08, 1.66)
    for x, z in ((0.55, 1.0), (-0.95, 1.05)):
        [o.beam("dark", (x, y, z), (x * 0.72, y, 2.12), 0.07) for y in (-0.50, 0.50)]
    o.box("dark", -0.78, 0.50, -0.56, 0.56, 2.10, 2.16)
    o.beam("dark", (0.36, 0, 1.0), (0.18, 0, 1.42), 0.05)
    for y in (-0.36, 0.36):
        o.box("dark", 1.0, 1.14, y - 0.06, y + 0.06, 0.10, 2.20)
        o.box("steel", 1.18, 2.28, y * 0.8 - 0.055, y * 0.8 + 0.055, 0.10, 0.145)
        o.box("steel", 1.14, 1.20, y * 0.8 - 0.055, y * 0.8 + 0.055, 0.10, 0.72)
    [o.box("dark", 1.0, 1.12, -0.42, 0.42, z, z + 0.09) for z in (0.34, 1.20, 2.12)]
    o.box("dark", 1.12, 1.18, -0.52, 0.52, 0.40, 0.50)
    for y in (-0.50, 0.50):
        o.wheel(0.62, y, 0.32, 0.22)
        o.wheel(-0.88, y, 0.27, 0.20)


def loader(o, body="yellow"):
    """the recovery telehandler that lifts stranded cars out: cab on its left, boom over the middle, forks in front"""
    o.side(body, [(-2.15, 0.62), (1.85, 0.62), (1.95, 0.95), (0.95, 1.12), (-1.85, 1.22), (-2.2, 1.0)], -0.62, 0.62)
    o.box(body, -0.95, 0.95, -1.05, -0.60, 0.55, 1.32)
    o.box("dark", -0.90, 0.90, -1.075, -1.05, 0.75, 1.22)
    o.box("dark", -2.28, -2.12, -0.70, 0.70, 0.60, 1.05)
    o.side("glass", [(-0.62, 1.10), (0.78, 1.10), (0.66, 1.75), (0.42, 2.30), (-0.50, 2.30), (-0.62, 1.75)], 0.20, 1.02)
    o.side(body, [(-0.68, 2.29), (0.50, 2.29), (0.42, 2.40), (-0.60, 2.40)], 0.15, 1.07)
    o.side(body, [(-0.70, 0.60), (0.86, 0.60), (0.82, 1.14), (-0.66, 1.14)], 0.18, 1.05)
    [o.beam("dark", a, b, 0.065) for y in (0.20, 1.02) for a, b in (((0.79, y, 1.1), (0.44, y, 2.30)), ((-0.63, y, 1.1), (-0.52, y, 2.30)))]
    o.box("orange", -0.12, 0.06, 0.52, 0.70, 2.40, 2.56)
    o.beam("yellow", (-1.95, -0.18, 1.62), (2.25, -0.18, 1.22), 0.30, 0.36)
    o.beam("dark", (2.2, -0.18, 1.23), (2.95, -0.18, 1.14), 0.22, 0.26)
    o.beam("steel", (-0.6, -0.18, 0.95), (0.7, -0.18, 1.22), 0.11)
    o.box("dark", -2.05, -1.72, -0.42, 0.06, 1.10, 1.72)
    o.beam("dark", (2.9, -0.18, 1.16), (3.05, -0.18, 0.45), 0.20)
    o.box("dark", 3.02, 3.12, -0.72, 0.48, 0.30, 0.95)
    [o.box("steel", 3.12, 4.25, y - 0.06, y + 0.06, 0.28, 0.335) for y in (-0.52, 0.28)]
    for x in (1.35, -1.45):
        [o.wheel(x, y, 0.58, 0.40, 18) for y in (-0.88, 0.88)]
        [o.box("dark", x - 0.62, x + 0.62, y - 0.21, y + 0.21, 1.20, 1.25) for y in (-0.88, 0.88)]


def shade(o, col="white", r=1.45, h=2.45, n=8, table=True):
    """a sunshade on its pole and foot, a table under it"""
    a = np.linspace(0, 2 * np.pi, n, endpoint=False) + 0.2
    T = (0, 0, h + 0.10)
    E_ = [(r * np.cos(k), r * np.sin(k), h - 0.52) for k in a]
    V_ = [(x, y, z - 0.16) for x, y, z in E_]
    for i in range(n):
        j = (i + 1) % n
        o.face(col, [E_[i], E_[j], T], (0, 0, 0))
        o.face("offwhite", [E_[i], E_[j], (0, 0, h + 0.06)], (0, 0, 9))
        o.face(col, [V_[i], V_[j], E_[j], E_[i]], (0, 0, h - 0.6))
        o.face("offwhite", [V_[i], V_[j], E_[j], E_[i]], (E_[i][0] * 3, E_[i][1] * 3, h - 0.6))
    o.beam("steel", (0, 0, 0), (0, 0, h), 0.045)
    o.box("dark", -0.3, 0.3, -0.3, 0.3, 0, 0.09)
    if table:
        o.box("white", 0.25, 1.05, -0.45, 0.45, 0.70, 0.74, bottom=True)
        [o.beam("steel", (x, y, 0), (x, y, 0.70), 0.035) for x in (0.32, 0.98) for y in (-0.38, 0.38)]
        [
            (
                o.box("blue", x, x + 0.42, y - 0.21, y + 0.21, 0.42, 0.47, bottom=True),
                o.box("blue", x + (0 if x < 0 else 0.38), x + (0.04 if x < 0 else 0.42), y - 0.21, y + 0.21, 0.47, 0.88),
                [o.beam("blue", (x + u, y + v, 0), (x + u, y + v, 0.42), 0.035) for u in (0.04, 0.38) for v in (-0.17, 0.17)],
            )
            for x, y in ((-0.55, -0.75), (1.25, 0.10))
        ]


def hut(o, l=7.2, w=3.4, h=2.62, over=0.62, col="white", base=0.14, hip=None):
    """a marshals' cabin with a flat roof that stands out all round, door and windows, an air conditioner"""
    x, y = l / 2, w / 2
    o.box("grey", -x - 0.5, x + 0.5, -y - 0.5, y + 0.5, -0.35, base)
    o.box(col, -x, x, -y, y, base, h)
    o.box("offwhite", -x - over, x + over, -y - over, y + over, h, h + 0.16, bottom=True)
    o.box("grey", -x - over + 0.15, x + over - 0.15, -y - over + 0.15, y + over - 0.15, h + 0.16, h + 0.19)
    if hip:  # a low tent roof in cream over it (T3: walk 130 s, satellite picture)
        X, Y, z, u = x + over + 0.02, y + over + 0.02, h + 0.14, (x + over) - (y + over) * 0.75
        E_ = [(-X, -Y, z), (X, -Y, z), (X, Y, z), (-X, Y, z)]
        A, B_ = (-u, 0, z + hip), (u, 0, z + hip)
        for f in ([E_[0], E_[1], B_, A], [E_[2], E_[3], A, B_], [E_[1], E_[2], B_], [E_[3], E_[0], A]):
            o.face("cream", f, (0, 0, 0))
    e = 0.02
    [o.box("glass", a, a + 1.25, -y - e, -y, 1.05, 2.0) for a in (-x + 0.5, -x + 2.3)]
    [o.box("steel", a - 0.05, a + 1.30, -y - 0.05, -y, 0.98, 1.05) for a in (-x + 0.5, -x + 2.3)]
    o.box("grey", x - 1.75, x - 0.85, -y - e, -y, base, 2.12)
    o.box("dark", x - 1.02, x - 0.95, -y - 0.05, -y - e, 1.05, 1.18)
    [o.box("glass", a, a + 1.0, y, y + e, 1.15, 1.95) for a in (-x + 0.8, x - 1.9)]
    o.box("offwhite", x, x + 0.32, -0.45, 0.45, 1.45, 2.05)
    o.box("dark", x + 0.32, x + 0.335, -0.36, 0.36, 1.52, 1.98)
    o.box("glass", -x - e, -x, -0.55, 0.55, 1.10, 1.95)


def cabinet(o, col="white", l=1.2, w=1.1, h=1.7):
    o.box("dark", -l / 2, l / 2, -w / 2, w / 2, 0, 0.12)
    o.box(col, -l / 2, l / 2, -w / 2, w / 2, 0.12, h)
    o.box("offwhite" if col != "white" else "grey", -l / 2 - 0.06, l / 2 + 0.06, -w / 2 - 0.06, w / 2 + 0.06, h, h + 0.06, bottom=True)
    o.box("dark", l / 2, l / 2 + 0.012, -w / 2 + 0.1, w / 2 - 0.1, h * 0.55, h * 0.57)
    o.box("dark", l / 2, l / 2 + 0.03, w / 2 - 0.25, w / 2 - 0.18, h * 0.42, h * 0.52)


def screen(o, w=7.0, h=3.94, z=1.15):
    """one face of the video wall: x = the way it looks. Panels in a black frame, the lattice and ballast that hold it up behind"""
    y = w / 2
    o.box("black", -0.20, 0, -y, y, z, z + h, bottom=True)
    o.box("screenback", -0.30, -0.20, -y + 0.01, y - 0.01, z + 0.01, z + h - 0.01, bottom=True)
    q = [(0.006, -y + 0.09, z + 0.09), (0.006, y - 0.09, z + 0.09), (0.006, y - 0.09, z + h - 0.09), (0.006, -y + 0.09, z + h - 0.09)]
    o.face("black", q, (-1, 0, z + h / 2), key="btvrace", uv=[(0, 1), (1, 1), (1, 0), (0, 0)])
    for k in range(1, 7):
        o.box("dark", -0.33, -0.30, -y + k * w / 7 - 0.02, -y + k * w / 7 + 0.02, z, z + h)
    [o.box("dark", -0.33, -0.30, -y, y, z + k * h / 4 - 0.02, z + k * h / 4 + 0.02) for k in (1, 2, 3)]
    for yy in np.linspace(-y + 0.25, y - 0.25, 4):
        o.beam("steel", (-0.38, yy, 0), (-0.38, yy, z + h - 0.1), 0.07)
        o.beam("steel", (-1.75, yy, 0), (-1.75, yy, z + 1.7), 0.06)
        o.beam("steel", (-1.75, yy, z + 1.7), (-0.38, yy, z + h - 0.5), 0.05)
        o.beam("steel", (-1.75, yy, 0.08), (0.05, yy, 0.08), 0.07)
        o.beam("steel", (-1.75, yy, 0.2), (-0.38, yy, z + 1.6), 0.045)
        o.beam("steel", (-1.75, yy, z + 1.65), (-0.38, yy, z + 1.65), 0.045)
    for zz in (0.08, z - 0.05, z + 1.7):
        o.beam("steel", (-1.75, -y + 0.25, zz), (-1.75, y - 0.25, zz), 0.05)
    o.beam("steel", (-0.02, -y, z - 0.04), (-0.02, y, z - 0.04), 0.07)
    [o.box("offwhite", -1.62, -0.62, yy - 0.5, yy + 0.5, 0.12, 1.02) for yy in np.linspace(-y + 1.35, y - 1.35, 3)]
    [o.box("dark", -1.64, -0.60, yy - 0.52, yy + 0.52, z_, z_ + 0.035) for yy in np.linspace(-y + 1.35, y - 1.35, 3) for z_ in (0.36, 0.72)]


def crane(o, l=7.5):
    """a camera crane on its tripod"""
    [o.beam("dark", (0.75 * np.cos(a), 0.75 * np.sin(a), 0), (0, 0, 1.45), 0.05) for a in (0.3, 2.4, 4.5)]
    o.box("dark", -0.12, 0.12, -0.12, 0.12, 1.40, 1.72)
    o.beam("dark", (-1.9, 0, 1.25), (l, 0, 3.35), 0.085)
    o.beam("steel", (-1.8, 0, 1.55), (l * 0.55, 0, 2.95), 0.02)
    o.box("black", -2.25, -1.8, -0.2, 0.2, 0.98, 1.42)
    o.box("black", l - 0.15, l + 0.30, -0.14, 0.14, 2.92, 3.24)
    o.beam("dark", (l + 0.05, 0, 3.24), (l + 0.05, 0, 3.42), 0.05)


def deck(o, l=3.0, w=2.2, z=1.15, h=2.25):
    """a marshals' platform with a flat roof: scaffold, boards, rails, steps at one end"""
    x, y = l / 2, w / 2
    P_ = [(a, b) for a in (-x + 0.06, x - 0.06) for b in (-y + 0.06, y - 0.06)]
    [o.beam("steel", (a, b, 0), (a, b, z + h), 0.055) for a, b in P_]
    o.box("wood", -x, x, -y, y, z - 0.07, z, bottom=True)
    o.box("white", -x - 0.3, x + 0.3, -y - 0.3, y + 0.3, z + h, z + h + 0.09, bottom=True)
    for zz in (z + 0.55, z + 1.05):
        [o.beam("steel", (-x + 0.06, b, zz), (x - 0.06, b, zz), 0.04) for b in (-y + 0.06, y - 0.06)]
        o.beam("steel", (x - 0.06, -y + 0.06, zz), (x - 0.06, y - 0.06, zz), 0.04)
    [o.beam("steel", (-x + 0.06, b, 0.1), (x - 0.06, b, z - 0.1), 0.035) for b in (-y + 0.06, y - 0.06)]
    [
        o.box("steel", -x - 0.28 * (k + 1), -x - 0.28 * k, -0.45, 0.45, z - 0.23 * (k + 1), z - 0.23 * (k + 1) + 0.04, bottom=True)
        for k in range(4)
    ]
    [o.beam("steel", (-x, b, z - 0.05), (-x - 1.25, b, 0), 0.05) for b in (-0.45, 0.45)]


def pagoda(o, a=6.0, eave=2.9, top=6.4, n=9):
    """a peaked white tent: four posts, a valance, the roof swept up to its mast, two closed sides"""
    h = a / 2
    [o.box("white", x - 0.05, x + 0.05, y - 0.05, y + 0.05, 0, eave) for x in (-h, h) for y in (-h, h)]
    C = [(-h, -h), (h, -h), (h, h), (-h, h)]
    r = np.linspace(1, 0.012, n)
    z = eave + (top - eave) * (1 - r) ** 1.9
    for (x0, y0), (x1, y1) in zip(C, C[1:] + C[:1]):
        for i in range(n - 1):
            q = [
                (x0 * r[i], y0 * r[i], z[i]),
                (x1 * r[i], y1 * r[i], z[i]),
                (x1 * r[i + 1], y1 * r[i + 1], z[i + 1]),
                (x0 * r[i + 1], y0 * r[i + 1], z[i + 1]),
            ]
            o.face("white", q, (0, 0, 0))
            o.face("offwhite", [(x, y, w - 0.02) for x, y, w in q], (0, 0, 30))
        o.face("white", [(x0, y0, eave - 0.32), (x1, y1, eave - 0.32), (x1, y1, eave), (x0, y0, eave)], (0, 0, eave))
        o.face(
            "offwhite",
            [
                (x0 * 0.995, y0 * 0.995, eave - 0.32),
                (x1 * 0.995, y1 * 0.995, eave - 0.32),
                (x1 * 0.995, y1 * 0.995, eave),
                (x0 * 0.995, y0 * 0.995, eave),
            ],
            (x0 * 9 + x1 * 9, y0 * 9 + y1 * 9, eave),
        )
    o.box("offwhite", -h, h, h - 0.03, h + 0.01, 0.05, eave - 0.3)
    o.box("offwhite", -h - 0.01, -h + 0.03, -h, h, 0.05, eave - 0.3)
    o.beam("steel", (0, 0, eave), (0, 0, top + 0.25), 0.04)
    [o.box("grey", x - 0.3, x + 0.3, y - 0.3, y + 0.3, 0, 0.22) for x in (-h, h) for y in (-h, h)]


def hoarding(B, m, P, h=1.65, col="navy"):
    """a fence of closed panels, 2.4 m each, with posts and feet behind"""
    for a, b in zip(P, P[1:]):
        a, b = np.array(a, float), np.array(b, float)
        L_ = np.linalg.norm(b - a)
        deg = np.degrees(np.arctan2(*(b - a)[::-1]))
        n = max(1, round(L_ / 2.4))
        for i in range(n):
            o = Obj(B, m, a + (b - a) * (i + 0.5) / n, deg)
            w = L_ / n / 2
            o.box(col, -w + 0.01, w - 0.01, -0.02, 0.02, 0.06, h, bottom=True)
            o.box("steel", -w - 0.025, -w + 0.025, 0.02, 0.07, 0, h + 0.04)
            o.beam("steel", (-w, 0.05, h * 0.7), (-w, 0.75, 0.04), 0.035)
            o.box("grey", -w - 0.2, -w + 0.2, 0.55, 0.95, 0, 0.14)


def tractor(o):
    """a farm tractor with a front loader, its roof and arms yellow (T6's exit, sprint 2024 from the air)"""
    o.side("red", [(0.10, 0.78), (1.78, 0.72), (1.86, 1.02), (1.78, 1.36), (0.10, 1.52)], -0.36, 0.36)
    o.box("dark", 1.86, 1.89, -0.30, 0.30, 0.80, 1.28)
    o.box("dark", -1.25, 1.55, -0.22, 0.22, 0.55, 0.80)
    o.beam("dark", (1.0, 0.28, 1.4), (1.0, 0.28, 2.25), 0.07)
    o.side("glass", [(-1.05, 1.15), (0.10, 1.15), (0.16, 1.60), (0.04, 2.28), (-0.98, 2.28)], -0.68, 0.68)
    [
        o.beam("dark", a, b, 0.07)
        for y in (-0.69, 0.69)
        for a, b in (((0.12, y, 1.1), (0.05, y, 2.30)), ((-1.05, y, 1.1), (-0.99, y, 2.30)), ((-0.45, y, 1.1), (-0.45, y, 2.30)))
    ]
    o.side("yellow", [(-1.18, 2.28), (0.26, 2.28), (0.18, 2.42), (-1.10, 2.42)], -0.80, 0.80)
    for y in (-0.86, 0.86):
        o.wheel(-0.62, y, 0.82, 0.44, 20)
        o.wheel(1.30, y * 0.92, 0.53, 0.30, 16)
        o.side(
            "red",
            [(-1.42, 1.32), (-0.98, 1.72), (-0.22, 1.72), (0.20, 1.38), (0.12, 1.32), (-0.26, 1.64), (-0.95, 1.64)][:5],
            *sorted((y * 0.72, y * 1.27)),
        )
    for y in (-0.56, 0.56):
        o.beam("yellow", (0.35, y, 1.05), (0.45, y, 1.75), 0.12)
        o.beam("yellow", (0.45, y, 1.72), (2.35, y, 2.05), 0.11, 0.16)
        o.beam("yellow", (2.33, y, 2.07), (3.25, y, 1.42), 0.11, 0.16)
        o.beam("steel", (0.55, y, 1.18), (1.75, y, 1.88), 0.07)
    o.beam("yellow", (2.33, -0.6, 2.05), (2.33, 0.6, 2.05), 0.10)
    o.box("dark", 3.22, 3.32, -0.62, 0.62, 0.95, 1.55)
    [o.box("steel", 3.32, 4.35, y - 0.05, y + 0.05, 0.96, 1.02) for y in (-0.42, 0.42)]
    o.box("dark", -1.62, -1.25, -0.55, 0.55, 0.62, 0.92)


def crane_truck(o):
    """a small yellow flatbed with a folding crane behind its cab, the arm laid back over the wooden deck (T6's exit, sprint 2024 from the air)"""
    o.box("dark", -2.95, 2.75, -0.42, 0.42, 0.52, 0.78)
    [o.wheel(x, y, 0.42, 0.28, 16) for x, y in ((2.15, 0.82), (2.15, -0.82), (-1.55, 0.80), (-1.55, -0.80), (-2.35, 0.80), (-2.35, -0.80))]
    o.box("dark", -3.05, 1.05, -1.02, 1.02, 0.82, 0.94)
    o.box("wood", -3.02, 1.02, -0.98, 0.98, 0.94, 1.00)
    [o.box("yellow", -3.08, 1.08, y - 0.035, y + 0.035, 0.84, 1.12) for y in (-1.04, 1.04)]
    o.box("yellow", -3.10, -3.03, -1.05, 1.05, 0.84, 1.12)
    [o.beam("dark", (x, y * 1.08, 0.86), (x, y * 1.08, 1.13), 0.05) for x in (-2.4, -1.5, -0.6, 0.3) for y in (-1, 1)]
    o.side("yellow", [(1.60, 0.62), (3.12, 0.62), (3.18, 1.30), (2.98, 2.18), (2.80, 2.32), (1.62, 2.32)], -0.98, 0.98)
    o.side("glass", [(3.165, 1.34), (3.19, 1.34), (3.00, 2.10), (2.975, 2.10)], -0.86, 0.86)
    o.box("dark", 3.14, 3.22, -0.96, 0.96, 0.52, 0.82)
    [o.box("white", 3.17, 3.21, y - 0.16, y + 0.16, 0.90, 1.06) for y in (-0.72, 0.72)]
    for y in (-1, 1):
        o.side("glass", [(2.02, 1.36), (2.96, 1.36), (2.82, 2.06), (2.02, 2.06)], *sorted((y * 0.985, y * 0.992)))
        o.beam("dark", (3.08, y * 1.0, 1.9), (3.16, y * 1.22, 1.9), 0.04)
        o.box("dark", 3.08, 3.18, *sorted((y * 1.18, y * 1.34)), 1.45, 1.92)
        o.beam("yellow", (1.30, y * 0.5, 0.60), (1.30, y * 1.18, 0.60), 0.14)
        o.box("steel", 1.20, 1.40, *sorted((y * 1.06, y * 1.20)), 0.16, 0.66)
    o.box("orange", 2.0, 2.24, -0.30, 0.30, 2.32, 2.44)
    o.box("yellow", 1.12, 1.48, -0.24, 0.24, 0.78, 1.55)
    o.beam("yellow", (1.30, 0, 1.5), (1.38, 0, 3.02), 0.26, 0.30)
    o.beam("yellow", (1.46, 0, 2.98), (-0.95, 0, 2.78), 0.22, 0.30)
    o.beam("dark", (-0.90, 0, 2.785), (-1.95, 0, 2.62), 0.16, 0.20)
    o.beam("steel", (1.18, 0, 1.75), (0.35, 0, 2.72), 0.10)
    o.beam("steel", (-1.92, 0, 2.60), (-1.92, 0, 2.20), 0.04)
    o.box("dark", -1.99, -1.85, -0.06, 0.06, 2.02, 2.22)
    o.box("steel", 0.55, 1.00, -0.80, 0.80, 1.00, 1.30)


def canopy4(o, l=3.0, w=3.0, h=2.75):
    """a white shelter: four posts, a flat canopy with a valance, a counter and an air conditioner under it"""
    x, y = l / 2, w / 2
    [o.beam("steel", (a, b, 0), (a, b, h), 0.06) for a in (-x + 0.05, x - 0.05) for b in (-y + 0.05, y - 0.05)]
    o.box("white", -x - 0.12, x + 0.12, -y - 0.12, y + 0.12, h - 0.22, h + 0.02, bottom=True)
    o.side("white", [(-x - 0.12, h + 0.02), (x + 0.12, h + 0.02), (x - 0.7, h + 0.42), (-x + 0.7, h + 0.42)], -y + 0.5, y - 0.5)
    o.box("grey", -x + 0.1, -x + 0.95, -y + 0.15, y - 0.5, 0, 1.75)
    o.box("dark", 0.2, 1.2, y - 0.85, y - 0.35, 0, 0.92, bottom=True)


def boomlift(o):
    """a blue boom lift: a low chassis on four wheels, the round grey counterweight, its arm folded steeply up and over, the basket at the end"""
    o.box("dark", -1.55, 1.55, -0.62, 0.62, 0.42, 0.92)
    [o.wheel(x, y, 0.50, 0.36, 18) for x in (-1.12, 1.12) for y in (-0.95, 0.95)]
    o.box("dark", -0.55, 0.55, -0.55, 0.55, 0.92, 1.14)
    a = np.linspace(0, 2 * np.pi, 18, endpoint=False)
    R = [(-0.35 + 1.45 * np.cos(k), 1.08 * np.sin(k)) for k in a]
    c = (-0.35, 0, 1.5)
    for (xa, ya), (xb, yb) in zip(R, R[1:] + R[:1]):
        o.face("grey", [(xa, ya, 1.14), (xb, yb, 1.14), (xb, yb, 1.72), (xa, ya, 1.72)], c)
        o.face(
            "grey",
            [(xa, ya, 1.72), (xb, yb, 1.72), (-0.35 + (xb + 0.35) * 0.82, yb * 0.82, 1.90), (-0.35 + (xa + 0.35) * 0.82, ya * 0.82, 1.90)],
            c,
        )
    o.face("offwhite", [(-0.35 + (x + 0.35) * 0.82, y * 0.82, 1.90) for x, y in R], c)
    o.beam("blue", (0.35, 0, 1.55), (-1.15, 0, 5.05), 0.34, 0.42)
    o.beam("steel", (0.62, 0, 1.55), (-0.25, 0, 3.55), 0.12)
    o.beam("blue", (-1.22, 0, 4.92), (2.10, 0, 6.05), 0.28, 0.36)
    o.beam("dark", (2.02, 0, 6.02), (3.05, 0, 6.32), 0.18, 0.22)
    o.beam("blue", (3.0, 0, 6.32), (3.55, 0, 5.62), 0.14, 0.18)
    o.box("dark", 3.35, 4.35, -0.80, 0.80, 5.35, 5.42, bottom=True)
    [o.beam("blue", (x, y, 5.4), (x, y, 6.45), 0.05) for x in (3.38, 4.32) for y in (-0.77, 0.77)]
    [
        (o.beam("blue", (x, -0.77, z), (x, 0.77, z), 0.045), o.beam("blue", (3.38, y, z), (4.32, y, z), 0.045))
        for z in (5.92, 6.45)
        for x, y in ((3.38, -0.77), (4.32, 0.77))
    ]


def minibus(o, col="white"):
    """a high-roofed white minibus: long side windows, sloped nose, sliding door on its right"""
    P = [(-2.44, 0.34), (2.40, 0.34), (2.46, 0.80), (2.36, 1.02), (1.92, 1.16), (1.30, 1.98), (0.95, 2.08), (-2.24, 2.10), (-2.40, 1.92)]
    o.side(col, P, -0.90, 0.90)
    f = lambda x: 1.16 + (1.92 - x) * (0.82 / 0.62)
    o.face("glass", [(1.90, -0.80, 1.20), (1.90, 0.80, 1.20), (1.335, 0.74, 1.945), (1.335, -0.74, 1.945)], (0, 0, 1.0))
    o.box("glass", -2.455, -2.425, -0.72, 0.72, 1.18, 1.80, bottom=True)
    for s in (-1, 1):
        q = lambda y: sorted((s * y, s * (y + 0.012)))
        [o.box("glass", a, b, *q(0.90), 1.18, 1.80, bottom=True) for a, b in ((-2.26, -1.42), (-1.36, -0.42), (-0.36, 0.52))]
        o.side("glass", [(0.60, 1.18), (1.70, 1.18), (1.22, 1.80), (0.60, 1.80)], *q(0.90))
        o.box("dark", -2.44, 2.42, *q(0.90), 0.34, 0.46, bottom=True)
        [o.box("grey", x - 0.008, x + 0.008, *q(0.902), 0.50, 2.0, bottom=True) for x in (-0.39, 0.56, 1.50)]
        o.box("grey", 0.36, 0.50, *q(0.912), 1.04, 1.08, bottom=True)
        o.box("dark", 1.52, 1.66, *sorted((s * 0.92, s * 1.10)), 1.14, 1.36, bottom=True)
        o.box("lamp", 2.30, 2.475, *sorted((s * 0.86, s * 0.56)), 0.78, 0.96, bottom=True)
        o.box("red", -2.46, -2.42, *sorted((s * 0.88, s * 0.76)), 0.80, 1.14, bottom=True)
        [o.wheel(x, s * 0.80, 0.34, 0.22, 16) for x in (1.62, -1.40)]
    o.box("dark", 2.42, 2.50, -0.86, 0.86, 0.34, 0.58, bottom=True)
    o.box("grey", 2.44, 2.475, -0.50, 0.50, 0.64, 0.80, bottom=True)
    o.box("dark", -2.52, -2.44, -0.86, 0.86, 0.36, 0.56, bottom=True)
    o.box("offwhite", -2.462, -2.44, -0.26, 0.26, 0.72, 0.86, bottom=True)


def shuttle(o, col="white"):
    """a seven metre shuttle bus with a rounded front: three long windows and a folding door on its right, a step of the roof over the windscreen, mirrors"""
    P = [(-3.45, 0.42), (3.30, 0.42), (3.48, 0.75), (3.44, 1.18), (3.10, 2.18), (2.80, 2.50), (2.50, 2.60), (-3.20, 2.60), (-3.44, 2.44)]
    o.side(col, P, -1.0, 1.0)
    o.box("offwhite", -2.9, 2.2, -0.86, 0.86, 2.60, 2.66)
    o.box("dark", -3.2, 3.1, -0.80, 0.80, 0.26, 0.42)
    o.face("glass", [(3.455, -0.90, 1.24), (3.455, 0.90, 1.24), (3.135, 0.84, 2.14), (3.135, -0.84, 2.14)], (0, 0, 1.4))
    o.box("glass", -3.462, -3.43, -0.78, 0.78, 1.42, 2.22, bottom=True)
    o.box("offwhite", -3.47, -3.44, -0.26, 0.26, 0.74, 0.88, bottom=True)
    for s in (-1, 1):
        q = lambda y: sorted((s * y, s * (y + 0.014)))
        [o.box("glass", a_, b_, *q(1.0), 1.38, 2.18, bottom=True) for a_, b_ in ((-3.24, -2.10), (-2.02, -0.62), (-0.54, 0.62))]
        o.side("glass", [(1.72, 1.30), (3.02, 1.30), (2.76, 2.18), (1.72, 2.18)], *q(1.0))
        o.box("cream", -3.44, 3.40, *q(1.0), 0.92, 1.0, bottom=True)
        o.box("dark", -3.30, 3.30, *q(1.0), 0.44, 0.56, bottom=True)
        if s < 0:
            [o.box("glass", a_, b_, *q(1.004), 0.70, 2.20, bottom=True) for a_, b_ in ((0.78, 1.14), (1.20, 1.56))]
        else:
            o.box("glass", 0.78, 1.56, *q(1.0), 1.38, 2.18, bottom=True)
        o.box("dark", 3.18, 3.30, *sorted((s * 1.06, s * 1.24)), 1.62, 1.98, bottom=True)
        o.box("lamp", 3.36, 3.50, *sorted((s * 0.92, s * 0.62)), 0.74, 0.94, bottom=True)
        o.box("red", -3.47, -3.43, *sorted((s * 0.94, s * 0.80)), 0.80, 1.20, bottom=True)
        [o.wheel(x, s * 0.88, 0.39, 0.24, 16) for x in (2.05, -1.90)]
    o.box("dark", 3.44, 3.54, -0.94, 0.94, 0.42, 0.66, bottom=True)


def pickup(o, top=False):
    """a silver double-cab pickup with a red frame in its open bed, or a closed canopy over it"""
    o.side("offwhite", [(-2.60, 0.42), (2.55, 0.42), (2.60, 0.78), (2.45, 0.98), (1.25, 1.10), (-2.60, 1.10)], -0.88, 0.88)
    o.side("offwhite", [(-0.72, 1.10), (1.25, 1.10), (0.62, 1.72), (-0.60, 1.74)], -0.78, 0.78)
    o.face("glass", [(1.262, -0.74, 1.12), (1.262, 0.74, 1.12), (0.64, 0.70, 1.70), (0.64, -0.70, 1.70)], (0, 0, 1.2))
    o.face("glass", [(-0.735, -0.70, 1.18), (-0.735, 0.70, 1.18), (-0.615, 0.66, 1.68), (-0.615, -0.66, 1.68)], (0.4, 0, 1.3))
    for y in (-0.785, 0.785):
        o.face("glass", [(-0.60, y, 1.14), (1.08, y, 1.14), (0.58, y, 1.66), (-0.52, y, 1.68)], (0, 0, 1.3))
        o.beam("offwhite", (0.16, y * 1.004, 1.12), (0.12, y * 1.004, 1.70), 0.07)
    o.box("dark", -2.52, -0.80, -0.76, 0.76, 1.09, 1.112)
    [o.box("offwhite", -2.60, -0.74, *sorted((y, y * 0.90)), 1.10, 1.30) for y in (-0.88, 0.88)]
    o.box("offwhite", -2.62, -2.54, -0.88, 0.88, 1.10, 1.30)
    (
        o.side("offwhite", [(-2.60, 1.10), (-0.70, 1.10), (-0.66, 1.74), (-2.36, 1.74)], -0.80, 0.80),
        [o.side("glass", [(-2.36, 1.22), (-0.86, 1.22), (-0.86, 1.62), (-2.22, 1.62)], *sorted((s * 0.80, s * 0.812))) for s in (-1, 1)],
        o.face("glass", [(-2.565, -0.66, 1.24), (-2.565, 0.66, 1.24), (-2.42, 0.62, 1.64), (-2.42, -0.62, 1.64)], (0, 0, 1.3)),
    ) if top else (
        [o.beam("red", (x, y, 1.1), (x, y, 1.78), 0.06) for x in (-2.35, -1.55, -0.9) for y in (-0.66, 0.66)],
        [o.beam("red", (-2.35, y, 1.76), (-0.9, y, 1.76), 0.06) for y in (-0.66, 0.66)],
    )
    o.box("dark", 2.55, 2.66, -0.80, 0.80, 0.40, 0.66)
    [o.box("lamp", 2.50, 2.615, *sorted((y, y * 0.72)), 0.74, 0.90) for y in (-0.82, 0.82)]
    [o.box("red", -2.635, -2.60, *sorted((y, y * 0.86)), 0.80, 1.02) for y in (-0.86, 0.86)]
    [o.wheel(x, y, 0.38, 0.25, 16) for x in (1.65, -1.62) for y in (-0.80, 0.80)]


def golf(o, col="white", roof=True):
    """an open cart for two; without a roof it is a quad"""
    o.box("dark", -1.05, 1.05, -0.42, 0.42, 0.26, 0.40)
    [o.wheel(x, y, 0.24, 0.18, 12) for x in (-0.78, 0.80) for y in (-0.52, 0.52)]
    o.side(col, [(0.52, 0.40), (1.22, 0.40), (1.18, 0.74), (0.78, 0.92), (0.62, 0.92)], -0.56, 0.56)
    o.side(col, [(-1.18, 0.40), (-0.30, 0.40), (-0.30, 0.70), (-1.10, 0.74)], -0.58, 0.58)
    o.box("black", -0.72, -0.24, -0.50, 0.50, 0.70, 0.80)
    o.box("black", -0.82, -0.70, -0.50, 0.50, 0.76, 1.18)
    o.beam("dark", (0.70, 0.22, 0.88), (0.46, 0.22, 1.08), 0.04)
    o.box("dark", 1.20, 1.25, -0.50, 0.50, 0.42, 0.56)
    if roof:
        [
            o.beam("dark", a, b, 0.035)
            for y in (-0.52, 0.52)
            for a, b in (((0.72, y, 0.9), (0.52, y, 1.82)), ((-0.98, y, 0.74), (-0.92, y, 1.82)))
        ]
        o.box("offwhite", -1.12, 0.68, -0.60, 0.60, 1.82, 1.88, bottom=True)


def box_truck(o):
    """a light lorry: yellow cab, plain white box with a yellow foot"""
    o.box("dark", -3.3, 3.2, -0.42, 0.42, 0.50, 0.78)
    o.side("yellow", [(1.92, 0.55), (3.42, 0.55), (3.46, 1.25), (3.22, 2.18), (3.02, 2.32), (1.92, 2.32)], -1.0, 1.0)
    o.side("glass", [(3.45, 1.32), (3.475, 1.32), (3.245, 2.14), (3.22, 2.14)], -0.88, 0.88)
    o.box("dark", 3.42, 3.50, -0.98, 0.98, 0.48, 0.80)
    [o.box("lamp", 3.445, 3.50, y - 0.16, y + 0.16, 0.88, 1.06) for y in (-0.74, 0.74)]
    for y in (-1, 1):
        o.side("glass", [(2.30, 1.36), (3.24, 1.36), (3.08, 2.06), (2.30, 2.06)], *sorted((y * 1.002, y * 1.012)))
        o.beam("dark", (3.30, y, 1.9), (3.40, y * 1.22, 1.9), 0.04)
        o.box("dark", 3.32, 3.42, *sorted((y * 1.18, y * 1.34)), 1.42, 1.92)
    o.box("offwhite", -3.55, 1.82, -1.12, 1.12, 0.84, 3.05, bottom=True)
    o.box("yellow", -3.56, 1.83, -1.13, 1.13, 0.84, 1.06)
    o.side("offwhite", [(1.95, 2.32), (2.95, 2.32), (1.95, 2.92)], -0.85, 0.85)
    [o.box("dark", -3.575, -3.555, y - 0.02, y + 0.02, 1.0, 2.95) for y in (0, -1.04, 1.04)]
    [o.box("red", -3.60, -3.56, *sorted((y, y * 0.78)), 0.66, 0.82) for y in (-1.05, 1.05)]
    for x in (2.55, -2.15):
        [o.wheel(x, y, 0.42, 0.26 if x > 0 else 0.42, 14) for y in (-0.88, 0.88)]


def bigbag(o):
    """a white one-tonne sack with its four loops"""
    o.side(
        "white",
        [(-0.40, 0.02), (0.40, 0.02), (0.50, 0.30), (0.49, 0.78), (0.36, 0.98), (-0.36, 0.98), (-0.49, 0.78), (-0.50, 0.30)],
        -0.46,
        0.46,
    )
    o.face("offwhite", [(-0.30, -0.38, 0.984), (0.30, -0.38, 0.984), (0.30, 0.38, 0.984), (-0.30, 0.38, 0.984)], (0, 0, 0))
    [o.beam("offwhite", (x * 0.40, y * 0.40, 0.88), (x * 0.26, y * 0.30, 1.20), 0.05) for x in (-1, 1) for y in (-1, 1)]


def build(B, m):
    """T1-T3 as in 2024. The heading of a hut's door side is its -y"""
    O = lambda c, deg, z=0.0: Obj(B, m, c, deg, z)
    a = np.array(
        (-280.8, -218.9)
    )  # the video wall's near corner: one face to T1's far stands, along the wall; one to the straight's stand (sprint 2024 from the air)
    for deg, sg in ((228.5, 1), (273.0, -1)):
        h = np.radians(deg)
        y = np.array([-np.sin(h), np.cos(h)])
        screen(O(a + (-1 if sg > 0 else 1) * y * 3.56 - np.array([np.cos(h), np.sin(h)]) * 0.02, deg))
    for f, c, deg in PLACES:
        f(O(c, deg))
    # the white cloth stretched along the outer side of the road round T1, man-high and half again (sprint 2024 from the air)
    hoarding(
        B,
        m,
        [
            (-412.2, -241.0),
            (-415.1, -227.8),
            (-417.8, -213.9),
            (-420.6, -199.8),
            (-423.2, -186.2),
            (-424.5, -171.8),
            (-424.4, -159.9),
            (-423.3, -148.0),
            (-420.9, -136.2),
            (-417.6, -126.2),
            (-414.2, -118.2),
        ],
        2.7,
        "white",
    )


T8X = lambda a, q: (
    -8.0 - 0.275 * a - 0.961 * q,
    249.0 - 0.961 * a + 0.275 * q,
)  # behind the wall that ends at T8's first opening: metres back from its end, metres behind its boards
T14X = lambda a, q: (
    749.2 - 0.962 * a + 0.275 * q,
    -313.2 + 0.275 * a + 0.962 * q,
)  # behind the tyre row at T14's tip: metres on from its orange end, metres behind its boards
T6X = lambda a, q: (
    -351.6 + 0.5736 * a + 0.8192 * q,
    346.6 - 0.8192 * a + 0.5736 * q,
)  # behind the wall before the way in at T6's exit: metres on from the wall's end, metres behind its boards


def cam_pole(o, h=5.7):
    """a grey camera mast: foot plate, slender post, a short arm with a white dome, a small box lower down"""
    o.box("steel", -0.2, 0.2, -0.2, 0.2, 0, 0.03)
    o.beam("steel", (0, 0, 0), (0, 0, h), 0.13)
    o.beam("steel", (0, 0, h - 0.05), (0.55, 0, h - 0.05), 0.07)
    o.box("white", 0.42, 0.68, -0.13, 0.13, h - 0.30, h - 0.08, bottom=True)
    o.box("dark", 0.47, 0.63, -0.08, 0.08, h - 0.38, h - 0.30, bottom=True)
    o.box("white", -0.2, -0.06, -0.16, 0.16, 1.2, 1.75, bottom=True)


def gate(o, l=3.6, h=2.35):
    """a closed double gate of mesh between two posts: a frame and one long brace to each leaf, a white sign in the middle"""
    for s in (-1, 1):
        o.beam("steel", (s * l / 2, 0, -0.2), (s * l / 2, 0, h + 0.12), 0.09)
        a, b = s * (l / 2 - 0.07), s * 0.04
        for z in (0.12, h):
            o.beam("steel", (a, 0, z), (b, 0, z), 0.045)
        for x in (a, b):
            o.beam("steel", (x, 0, 0.12), (x, 0, h), 0.045)
        o.beam("steel", (a, 0, h - 0.03), (b, 0, 0.15), 0.04)
        [o.beam("steel", (a, 0, z), (b, 0, z), 0.012) for z in np.arange(0.36, h - 0.1, 0.24)]
        [o.beam("steel", (x, 0, 0.12), (x, 0, h), 0.012) for x in np.arange(min(a, b) + 0.2, max(a, b) - 0.1, 0.24)]
    o.box("white", -0.42, 0.42, -0.035, -0.02, 1.02, 1.48, bottom=True)
    o.box("white", -0.42, 0.42, 0.02, 0.035, 1.02, 1.48, bottom=True)


def shed(o, l=24.6, w=8.9, hi=3.15, lo=2.45):
    """the gardeners' shed in the hedge before T11's end: a long lean-to under old white corrugated sheets that have begun to rust, posts, sheet walls at its back and ends, the front half open to the yard; tools, sacks, a mower's trailer inside"""
    x, y = l / 2, w / 2
    h = lambda v: lo + (hi - lo) * (v + y) / w
    rng = np.random.default_rng(11)
    o.box("grey", -x, x, -y, y, -0.3, 0.06)
    n = 50
    W = l + 0.7  # the sheets: half a metre wide, every other one a hand lower; rust runs down from the nails
    for i in range(n):
        a, b = -W / 2 + W * i / n, -W / 2 + W * (i + 1) / n
        q = i % 2 * 0.035
        c = "white" if rng.random() < 0.55 else "offwhite" if rng.random() < 0.75 else "cream"
        Y0, Y1 = -y - 0.35, y + 0.35
        o.face(c, [(a, Y0, h(Y0) + 0.10 - q), (b, Y0, h(Y0) + 0.10 - q), (b, Y1, h(Y1) + 0.10 - q), (a, Y1, h(Y1) + 0.10 - q)], (0, 0, 0))
        o.face(
            "steel", [(a, Y0, h(Y0) + 0.07 - q), (a, Y1, h(Y1) + 0.07 - q), (b, Y1, h(Y1) + 0.07 - q), (b, Y0, h(Y0) + 0.07 - q)], (0, 0, 9)
        )
        if rng.random() < 0.55:
            v0 = rng.uniform(-y, y * 0.5)
            v1 = v0 + rng.uniform(0.7, 2.6)
            e = rng.uniform(0.10, 0.19)
            m = (a + b) / 2 + rng.uniform(-0.08, 0.08)
            o.face(
                "rust" if rng.random() < 0.5 else "canvas",
                [
                    (m - e, v0, h(v0) + 0.108 - q),
                    (m + e, v0, h(v0) + 0.108 - q),
                    (m + e * 0.7, min(v1, Y1), h(min(v1, Y1)) + 0.108 - q),
                    (m - e * 0.7, min(v1, Y1), h(min(v1, Y1)) + 0.108 - q),
                ],
                (0, 0, 0),
            )
    for u in np.linspace(-x + 0.1, x - 0.1, 9):
        [o.beam("steel", (u, v, 0), (u, v, h(v) + 0.03), 0.10) for v in (-y + 0.1, y - 0.1)]
        o.beam("steel", (u, -y - 0.2, h(-y - 0.2) + 0.02), (u, y + 0.2, h(y + 0.2) + 0.02), 0.08, 0.12)
    for v in (-y + 0.1, 0, y - 0.1):
        o.beam("wood", (-x - 0.2, v, h(v) - 0.02), (x + 0.2, v, h(v) - 0.02), 0.07)
    o.box("siding", -x, x, -y, -y + 0.05, 0.1, h(-y) - 0.08)
    o.side("siding", [(-x, 0.1), (-x + 0.05, 0.1), (-x + 0.05, lo - 0.05), (-x, lo - 0.05)], -y, y)
    o.side("siding", [(x - 0.05, 0.1), (x, 0.1), (x, lo - 0.05), (x - 0.05, lo - 0.05)], -y, y)
    o.box("siding", 0.6, x, y - 0.05, y, 0.1, hi - 0.12)
    [o.box("offwhite", a - 0.02, a + 0.02, -y - 0.012, -y, 0.1, h(-y) - 0.08) for a in np.arange(-x + 0.5, x, 0.5)]
    [o.box("offwhite", a - 0.02, a + 0.02, y, y + 0.012, 0.1, hi - 0.12) for a in np.arange(1.1, x, 0.5)]
    o.box("wood", -11.4, -8.8, -3.7, -2.4, 0.06, 0.95)
    o.box("wood", -11.2, -9.0, -3.6, -2.5, 0.95, 1.5)
    o.box("tarp", -7.6, -5.2, -3.6, -1.9, 0.06, 1.25)
    o.box("steel", -4.4, -2.0, -3.9, -3.2, 0.06, 1.9)
    o.box("offwhite", 6.9, 9.4, -3.4, -1.8, 0.06, 1.1)
    o.box("yellow", -0.9, 0.6, -2.8, -1.8, 0.35, 0.95)
    [o.box("tyre", a, a + 0.3, b, b + 0.12, 0.06, 0.40) for a in (-0.7, 0.1) for b in (-2.92, -1.80)]
    [o.beam("wood", (3.0 + 0.25 * k, -3.6, 0.06), (3.1 + 0.25 * k, -3.72, 1.7), 0.04) for k in range(5)]
    o.box("cream", 4.4, 6.6, -3.0, -1.4, 0.06, 0.8)


PLACES = [
    (pagoda, (-132.7, -267.9), 13.2),
    (lambda o: cabinet(o, "offwhite", 3.4, 1.9, 2.1), (-198.9, 137.0), 0.0),
    (lambda o: cabinet(o, "grey", 2.4, 1.7, 1.9), (-198.9, 133.2), 0.0),
    (lambda o: gate(o, 5.0), (-286.65, 239.1), 6.5),
    # at the foot of the control building (race 2024 from the air, frame 43): two shuttle buses side-on behind the railing of the way down, a light mast at the corner; the marshals' two sunshades with their case and a grey cabinet behind the wall inside T1
    (shuttle, (-127.5, -191.9), 96.0),
    (lambda o: shuttle(o, "cream"), (-124.2, -188.7), 96.0),
    (lambda o: cam_pole(o, 6.8), (-119.0, -197.6), 200.0),
    (shade, (-162.3, -198.1), 20.0),
    (lambda o: shade(o, table=False), (-165.0, -201.7), 0.0),
    (lambda o: shade(o, table=False), (-161.4, -201.2), 38.0),
    (lambda o: cabinet(o, "dark", 1.3, 0.8, 1.1), (-163.5, -199.9), 128.0),
    (lambda o: cabinet(o, "grey", 1.2, 0.9, 2.0), (-171.6, -208.0), 132.0),
    (shed, (65.95, 502.25), 85.35),
    (lambda o: cabinet(o, "white", 1.3, 0.8, 1.6), (71.1, 528.1), 120.0),
    (lambda o: o.box("white", -0.05, 0.05, -0.05, 0.05, -0.2, 1.2), (61.5, 527.5), 0.0),  # before T11's end
    # T10's exit and the way to T11 (sprint 2024 from the air, frames 38-55): the marshals' white canopy, cases and grey cabin by the road between the two tyre rows; the sunshade by the fence before the opening on the other side; behind the long wall a light lorry, cases, two sunshades at its end
    (lambda o: canopy4(o, 2.3, 2.0, 2.4), (224.9, 397.4), 123.0),
    (lambda o: cabinet(o, "dark", 1.2, 0.8, 0.9), (226.3, 395.0), 123.0),
    (lambda o: cabinet(o, "lblue", 1.3, 1.1, 2.1), (234.8, 390.4), 123.0),
    (lambda o: cabinet(o, "white", 0.8, 0.6, 1.1), (240.3, 380.0), 130.0),
    (shade, (195.6, 330.4), 40.0),
    (box_truck, (129.5, 449.3), 114.0),
    (lambda o: cabinet(o, "white", 1.2, 0.8, 1.35), (133.4, 440.6), 116.0),
    (lambda o: cabinet(o, "black", 1.0, 0.7, 0.8), (134.0, 437.0), 116.0),
    (lambda o: shade(o, table=False), (123.6, 458.2), 0.0),
    (lambda o: cabinet(o, "grey", 1.6, 0.8, 1.3), (122.4, 461.0), 116.0),
    (shade, (644.1, -191.2), 0.0),
    (lambda o: cabinet(o, "white", 1.0, 0.8, 1.6), (656.9, -205.8), 126.0),
    (lambda o: cam_pole(o, 6.5), (657.9, -207.1), 36.0),  # T15's exit, behind the rail (race 2024 from the air)
    (lambda o: pagoda(o, 5.0, 2.8, 5.6), (-139.2, -268.9), 13.2),
    (gen_truck, (-289.6, -211.2), 129.0),
    (box_truck, (-268.8, -206.2), 97.9),
    (lambda o: golf(o, "orange", False), (-262.4, -196.4), 285.0),
    (shade, (-260.2, -199.9), 20.0),
    (lambda o: shade(o, table=False), (-258.7, -202.6), 0.0),
    (pickup, (-256.2, -234.0), -39.0),
    (toilet, (-264.6, -193.2), 185.0),
    (forklift, (-265.6, -186.8), 262.0),
    (loader, (-301.2, -136.6), 205.0),
    (shade, (-292.0, -137.2), 30.0),
    (shade, (-289.0, -136.5), 200.0),
    (shade, (-212.6, -152.6), 70.0),
    (shade, (-211.0, -149.4), 250.0),
    (lambda o: hut(o, col="grey", hip=0.62), (-250.4, -224.3), -19.0),
    (cabinet, (-245.2, -227.0), 251.0),
    (lambda o: cabinet(o, "teal", 2.4, 1.5, 1.9), (-262.6, -222.9), 250.0),
    (lambda o: shade(o, table=False), (-273.2, -230.6), 0.0),
    (lambda o: cabinet(o, "white", 1.5, 1.3, 1.95), (-213.9, -177.6), 40.0),
    (crane, (-209.4, -178.8), 20.0),
    # the way in before T1 (opening lap 2024 from the air): the marshals' sunshade beside the orange boards, two cabinets behind the fence, the camera mast and its cabinet by the chain-link
    (lambda o: shade(o, table=False), (-77.7, -234.7), 13.0),
    (lambda o: cabinet(o, "white", 0.9, 0.7, 1.35), (-112.3, -243.1), 283.2),
    (lambda o: cabinet(o, "dark", 0.8, 0.7, 0.95), (-122.9, -244.9), 283.2),
    (cam_pole, (-128.8, -251.5), 103.2),
    (lambda o: cabinet(o, "offwhite", 1.2, 0.8, 1.25), (-125.4, -251.8), 103.2),
    # the spectators' walk outside T5 to T7 (sprint 2024 from the air): a white cabin across the walk's inner edge, a white tent, a grey cabin behind the hedge by the road
    (lambda o: hut(o, 6.0, 2.9, 2.6, 0.25), (-363.9, 458.4), 52.6),
    (lambda o: pagoda(o, 4.4, 2.6, 4.9), (-268.3, 329.2), -68.4),
    (lambda o: hut(o, 6.0, 2.4, 2.7, 0.12, "grey"), (-232.9, 303.0), 110.2),
    (deck, (-291.0, -50.6), 176.0),
    (lambda o: deck(o, 2.0, 1.6, 0.5, 2.1), (-279.7, -52.3), 166.0),
    (lambda o: deck(o, 2.4, 1.8, 1.0, 2.2), (-375.5, -77.3), 225.0),
    (lambda o: deck(o, 2.0, 1.6, 0.5, 2.1), (-380.0, -61.8), 212.0),
    # T8 (race and sprint 2024 from the air): the marshals' place at the first opening; the canopy in the gap of the second row of boards, the recovery loader and the cabinets before the second opening
    (lambda o: canopy4(o, 2.2, 1.6, 2.4), T8X(4.4, 3.4), 74.0),
    (lambda o: cabinet(o, "grey", 1.7, 0.8, 0.95), T8X(4.4, 3.4), 74.0),
    (lambda o: cabinet(o, "white", 1.0, 0.7, 1.1), T8X(7.6, 2.9), 74.0),
    (toilet, T8X(17.0, 2.9), 344.0),
    (minibus, T8X(10.8, 5.1), 74.0),
    (lambda o: pickup(o, True), T8X(20.8, 5.5), 73.0),
    (lambda o: cabinet(o, "grey", 1.6, 0.8, 1.5), T8X(25.0, 3.0), 74.0),
    (lambda o: cabinet(o, "dark", 1.1, 0.8, 0.9), T8X(28.6, 4.4), 60.0),
    # outside T1, behind the tyre row right of the way through the gravel (sprint 2024 from the air, 33-36 and 43): two sunshades with a canopy between them, a red quad, a golf cart, the blue toilet; further on two cabinets
    (lambda o: golf(o, "red", False), (-414.4, -186.8), 84.0),
    (shade, (-414.8, -189.6), 60.0),
    (lambda o: canopy4(o, 2.4, 2.0, 2.5), (-414.9, -192.2), 84.0),
    (shade, (-415.1, -194.8), 230.0),
    (golf, (-416.0, -197.2), 266.0),
    (toilet, (-414.3, -199.3), 178.0),
    (lambda o: cabinet(o, "offwhite", 1.5, 0.9, 1.35), (-415.4, -201.4), 95.0),
    (lambda o: cabinet(o, "grey", 1.3, 0.8, 0.7), (-414.9, -206.4), 97.0),
    (lambda o: canopy4(o, 2.6, 2.0, 2.6), (86.7, 325.2), 171.0),
    (lambda o: cabinet(o, "grey", 1.2, 0.8, 1.5), (90.4, 324.4), 171.0),
    (loader, (154.6, 296.6), 148.0),
    (lambda o: cabinet(o, "grey", 1.8, 0.9, 1.6), (159.2, 292.9), 148.0),
    (lambda o: cabinet(o, "white", 1.2, 0.8, 1.0), (162.6, 290.8), 148.0),
    # outside T9, behind the tyre row (sprint 2024 from the air, 48-62): a white cabinet, the blue toilet where the second row of boards ends, a silver pickup, the marshals' shelter and a grey case before the opening
    (lambda o: cabinet(o, "white", 0.9, 0.6, 1.25), (151.0, 177.3), 298.0),
    (toilet, (170.4, 137.1), 28.0),
    (pickup, (172.8, 132.0), 299.0),
    (lambda o: canopy4(o, 2.6, 1.8, 2.5), (175.4, 128.2), 299.0),
    (lambda o: cabinet(o, "grey", 1.8, 0.9, 1.35), (176.5, 125.3), 299.0),
    # T14 (race and sprint 2024 from the air): on the service road behind the black, green and blue boards the marshals' sunshades, a grey cabin, the boom lift, the recovery tractor, the crane truck and a pickup; two vans before T15
    (shade, (813.7, -433.7), 40.0),
    (lambda o: shade(o, table=False), (810.9, -432.9), 0.0),
    (lambda o: cabinet(o, "grey", 2.0, 1.5, 2.1), (807.3, -431.9), 340.0),
    (boomlift, (802.6, -431.2), 159.0),
    (tractor, (796.6, -428.9), 158.0),
    (crane_truck, (786.6, -426.6), 155.0),
    (pickup, (777.6, -422.4), 333.0),
    (lambda o: shade(o, table=False), (736.0, -402.6), 0.0),
    *[(bigbag, T14X(a_, q_), 164.0 + r_) for a_, q_, r_ in ((4.5, 2.05, 4.0), (8.1, 2.0, -6.0), (9.7, 2.1, 3.0), (11.3, 2.0, 8.0))],
    (lambda o: cabinet(o, "dark", 1.1, 0.7, 0.62), T14X(5.7, 2.2), 164.0),
    (lambda o: cabinet(o, "dark", 0.9, 0.8, 0.75), T14X(8.9, 2.75), 173.0),
    (lambda o: cabinet(o, "grey", 0.7, 0.7, 1.05), T14X(12.7, 1.95), 164.0),
    (
        lambda o: (
            o.beam("white", (0, 0, 0), (0, 0, 3.5), 0.11),
            o.box("red", -0.16, 0.16, -0.16, 0.16, 1.15, 1.32, bottom=True),
            o.box("grey", -0.25, 0.25, -0.25, 0.25, 0, 0.08),
        ),
        T14X(3.3, 1.75),
        164.0,
    ),
    # T6 as the sprint helicopter showed it in 2024: behind the wall before the way in at its exit, and on the service road outside its braking zone
    (lambda o: canopy4(o, 2.0, 2.0, 2.45), T6X(-30.0, 4.4), 124.0),
    (lambda o: cabinet(o, "dark", 1.0, 0.7, 0.85), T6X(-7.0, 3.6), 124.0),
    (lambda o: toilet(o, "grey"), T6X(-10.0, 3.9), 214.0),
    (tractor, T6X(-13.4, 4.6), 306.0),
    (crane_truck, T6X(-19.6, 4.5), 305.2),
    (lambda o: shade(o, table=False), T6X(-33.2, 4.4), 0.0),
    (toilet, (-477.2, 325.4), 198.0),
    (toilet, (-477.65, 326.85), 198.0),
    (lambda o: cabinet(o, "grey", 2.2, 1.5, 2.0), (-475.0, 322.6), 108.0),
    (lambda o: shade(o, table=False), (-404.1, 415.4), 0.0),
    (lambda o: cabinet(o, "white", 1.0, 0.8, 1.3), (-405.4, 417.8), 144.0),
]  # the two behind the opening outside T2 (walk 102-106 s)


# ---- (satellite) the event yard inside T7: two rows of arched tents with striped awnings between them, sheds behind, stacks of cases, water barriers, cabins; the long white canopy along the kart circuit
def _roof(o, col, R, y, inner="offwhite", edge="white", th=0.07):
    """a thin roof over the line R of (x, z), from -y to y: outside, inside, and its four edges"""
    for i, ((xa, za), (xb, zb)) in enumerate(zip(R, R[1:])):
        c = col(i) if callable(col) else col
        o.face(c, [(xa, -y, za), (xb, -y, zb), (xb, y, zb), (xa, y, za)], ((xa + xb) / 2, 0, -50))
        o.face(inner, [(xa, -y, za - th), (xb, -y, zb - th), (xb, y, zb - th), (xa, y, za - th)], ((xa + xb) / 2, 0, 90))
        [
            o.face(edge, [(xa, v, za), (xb, v, zb), (xb, v, zb - th), (xa, v, za - th)], ((xa + xb) / 2, 0, (za + zb) / 2 - th / 2))
            for v in (-y, y)
        ]
    [o.face(edge, [(x, -y, z), (x, y, z), (x, y, z - th), (x, -y, z - th)], (0, 0, z)) for x, z in (R[0], R[-1])]


def vault(o, l=13.0, w=10.0, eave=3.3, rise=1.9, back=True, col="white"):
    """an event tent with an arched roof: steel posts and arches, seams in the cloth, a sheet at the back"""
    x, y, n = l / 2, w / 2, 14
    R = [(-x + l * i / n, eave + rise * (1 - (2 * i / n - 1) ** 2)) for i in range(n + 1)]
    _roof(o, lambda i: "offwhite" if i % 5 == 2 else col, R, y + 0.25)
    for v in (-y, -y / 3, y / 3, y):
        [o.beam("steel", (a, v, 0), (a, v, eave), 0.12) for a in (-x + 0.06, x - 0.06)]
        o.beam("steel", (-x, v, eave - 0.12), (x, v, eave - 0.12), 0.08, 0.12)
        [o.beam("steel", (a[0], v, a[1] - 0.14), (b[0], v, b[1] - 0.14), 0.07, 0.10) for a, b in zip(R[::2], R[2::2])]
        [o.beam("steel", (q * x, v, eave - 0.1), (q * x, v, eave + rise * (1 - q * q) - 0.15), 0.06) for q in (-0.43, 0, 0.43)]
    [o.beam("steel", (a, -y, eave - 0.1), (a, y, eave - 0.1), 0.09) for a in (-x + 0.06, x - 0.06)]
    [o.box("grey", a - 0.25, a + 0.25, v - 0.25, v + 0.25, -0.05, 0.10) for a in (-x + 0.06, x - 0.06) for v in (-y, y)]
    if back:
        Q = [(-x, 0.05), (x, 0.05)] + [(a, z - 0.1) for a, z in R[::-1]]
        [o.face("offwhite", [(a, v, z) for a, z in Q], (0, m_, 2)) for v, m_ in ((-y + 0.14, -99), (-y + 0.10, 99))]


def awning(o, l=6.0, w=10.0, h=3.0, a="red", b="white", step=0.75):
    """a low striped awning between two tents: a slightly bowed roof with a scalloped front"""
    x, y = l / 2, w / 2
    n = max(2, round(l / step))
    R = [(-x + l * i / n, h + 0.45 * (1 - (2 * i / n - 1) ** 2)) for i in range(n + 1)]
    _roof(o, lambda i: (a, b)[i % 2], R, y, edge=b)
    for v in (-y, 0, y):
        [o.beam("steel", (q, v, 0), (q, v, h), 0.08) for q in (-x + 0.05, x - 0.05)]
        o.beam("steel", (-x, v, h - 0.08), (x, v, h - 0.08), 0.06, 0.08)
    for i in range(n):
        q, r = R[i], R[i + 1]
        [
            o.face(
                (a, b)[i % 2],
                [(q[0], v, q[1]), (r[0], v, r[1]), (r[0], v, r[1] - 0.38), ((q[0] + r[0]) / 2, v, q[1] - 0.52), (q[0], v, q[1] - 0.38)],
                ((q[0] + r[0]) / 2, m_, q[1]),
            )
            for v in (-y - 0.01, y + 0.01)
            for m_ in (-99, 99)
        ]


def yard_shed(o, l=13.0, w=9.0, eave=3.2, ridge=4.4, one="silver", two="silver"):
    """a sheet shed under a low ridge, its front half open: ribs on roof and walls, a gutter, posts"""
    x, y = l / 2, w / 2
    W = l + 0.5
    n = int(W / 0.62)
    o.box("grey", -x, x, -y, y, -0.2, 0.05)
    for sg, c in ((1, one), (-1, two)):
        Y, Z = sg * (y + 0.35), eave - 0.06
        o.face(c, [(-W / 2, 0, ridge), (W / 2, 0, ridge), (W / 2, Y, Z), (-W / 2, Y, Z)], (0, 0, -40))
        o.face("steel", [(-W / 2, 0, ridge - 0.06), (W / 2, 0, ridge - 0.06), (W / 2, Y, Z - 0.06), (-W / 2, Y, Z - 0.06)], (0, 0, 40))
        for i in range(n + 1):
            a = -W / 2 + W * i / n
            o.face(
                "steel" if c != "steel" else "grey",
                [(a - 0.035, 0, ridge + 0.035), (a + 0.035, 0, ridge + 0.035), (a + 0.035, Y, Z + 0.035), (a - 0.035, Y, Z + 0.035)],
                (0, 0, -40),
            )
        o.beam("steel", (-W / 2, Y, Z - 0.05), (W / 2, Y, Z - 0.05), 0.12)
    for a in (-x, x):
        o.face("siding", [(a, -y, 0.05), (a, y, 0.05), (a, y, eave), (a, 0, ridge - 0.08), (a, -y, eave)], (0, 0, 2))
        o.face(
            "grey",
            [(a * 0.996, -y, 0.05), (a * 0.996, y, 0.05), (a * 0.996, y, eave), (a * 0.996, 0, ridge - 0.08), (a * 0.996, -y, eave)],
            (a * 9, 0, 2),
        )
    o.box("siding", -x, x, -y, -y + 0.06, 0.05, eave)
    o.box("siding", -x, -x * 0.3, y - 0.06, y, 0.05, eave)
    [o.beam("steel", (a, y - 0.06, 0), (a, y - 0.06, eave), 0.12) for a in np.linspace(-x * 0.3, x, 4)]
    [o.box("offwhite", a - 0.02, a + 0.02, -y - 0.014, -y, 0.05, eave) for a in np.arange(-x + 0.6, x, 0.6)]


def longroof(o, l=51.0, w=2.6, h=2.7):
    """a long white canopy on a row of posts, as over a walkway"""
    x, y = l / 2, w / 2
    _roof(o, "white", [(-x, h), (0, h), (x, h)], y)
    n = int(l / 4.6)
    [
        (
            o.beam("offwhite", (a, -y + 0.2, 0), (a, -y + 0.2, h - 0.05), 0.10),
            o.beam("offwhite", (a, -y + 0.2, h - 0.12), (a, y - 0.1, h - 0.10), 0.07, 0.10),
        )
        for a in np.linspace(-x + 0.2, x - 0.2, n)
    ]
    o.beam("offwhite", (-x, y - 0.1, h - 0.12), (x, y - 0.1, h - 0.12), 0.07, 0.1)


def barriers_(o, n=15, a="red", b="white", l=1.5):
    """plastic water barriers in a row, colours in turn"""
    for i in range(n):
        u = (i - (n - 1) / 2) * l
        c = (a, b)[i % 2]
        o.beam(c, (u - l / 2 + 0.03, 0, 0.11), (u + l / 2 - 0.03, 0, 0.11), 0.46, 0.22)
        o.beam(c, (u - l / 2 + 0.03, 0, 0.5), (u + l / 2 - 0.03, 0, 0.5), 0.20, 0.62)


def stacks(o, l=12.0, w=5.0, seed=4):
    """cases, folded tables and crates standing about on pallets"""
    r = np.random.default_rng(seed)
    for a in np.arange(-l / 2 + 0.8, l / 2 - 0.5, 1.75):
        for v in np.arange(-w / 2 + 0.7, w / 2 - 0.4, 1.6):
            if r.random() < 0.2:
                continue
            c = str(r.choice(["white", "orange", "white", "red", "offwhite", "blue", "cream", "dark"]))
            p, q, h = r.uniform(0.45, 0.68), r.uniform(0.4, 0.62), r.uniform(0.45, 1.5)
            x, y = a + r.uniform(-0.15, 0.15), v + r.uniform(-0.12, 0.12)
            o.box("wood", x - p, x + p, y - q, y + q, 0, 0.13)
            o.box(c, x - p + 0.04, x + p - 0.04, y - q + 0.04, y + q - 0.04, 0.13, 0.13 + h)


_Y7 = lambda u, v: (-207.1 + 0.861 * u + 0.509 * v, 300.0 + 0.509 * u - 0.861 * v)
PLACES += [
    (lambda o: awning(o, 3.2, 9.4, 2.7, "lblue", "lblue"), _Y7(1.6, 5.0), 30.6),
    (vault, _Y7(9.8, 5.0), 30.6),
    (awning, _Y7(20.2, 5.0), 30.6),
    (lambda o: vault(o, 13.8), _Y7(31.2, 5.0), 30.6),
    (lambda o: awning(o, 5.3, 9.6), _Y7(40.9, 5.0), 30.6),
    (lambda o: awning(o, 6.1, 9.6, 3.0, "blue", "blue"), _Y7(46.7, 5.0), 30.6),
    (lambda o: vault(o, 11.6), _Y7(55.7, 5.0), 30.6),
    (lambda o: awning(o, 4.4, 10.0), _Y7(65.2, 5.0), 30.6),
    (lambda o: vault(o, 14.4), _Y7(9.6, 15.6), 30.6),
    (lambda o: awning(o, 5.4, 9.0), _Y7(19.9, 15.4), 30.6),
    (lambda o: stacks(o, 7.0, 6.0, 5), _Y7(27.6, 15.0), 30.6),
    (lambda o: stacks(o, 15.0, 6.4), _Y7(41.0, 14.6), 30.6),
    (lambda o: stacks(o, 5.6, 7.0, 9), _Y7(62.4, 17.0), 30.6),
    (lambda o: yard_shed(o, 13.6, 9.4, 3.2, 4.3, "silver", "cream"), (-163.3, 284.3), 30.6),
    (lambda o: yard_shed(o, 12.6, 11.0, 3.4, 4.8), (-146.4, 297.1), 30.6),
    (lambda o: yard_shed(o, 12.6, 7.4, 3.0, 4.0, "siding", "siding"), (-182.9, 277.9), 30.6),
    (lambda o: stacks(o, 4.0, 9.0, 12), (-176.6, 279.6), 30.6),
    (barriers_, (-163.6, 276.6), 28.0),
    (lambda o: barriers_(o, 11), (-160.4, 280.2), 28.0),
    (longroof, (-190.8, 342.5), 27.3),
    (lambda o: awning(o, 10.4, 10.6, 3.6, "blue", "blue", 2.6), (-151.6, 355.6), 32.0),
]
