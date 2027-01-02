"""The paddock's west end as it stood at the 2024 race, each a whole thing from every side: the two joined white marquees with their hoarding, the event hall with its big screen, the star tent, the tall red poster in its frame with
flagpoles, info boards, lamps. Places measured off the 2024 helicopter shots (true metres), sizes from the same shots. Called by buildings.py; plain colours from raceweek.py's sheet, printed faces from parts/paddock_sheet.jpg."""

import numpy as np
from raceweek import Obj, pagoda, hoarding, toilet
from surround import street_lamp
from paddock_sheet import uv


def printed(o, k, q, mid):
    o.face("black", q, mid, key="bpad", uv=uv(k))  # q: lower left, lower right, upper right, upper left as you look at it


def big_tent(o, l=54.0, w=18.0, eave=4.0, top=6.8, hip=4.5):
    """two long hipped tents side by side, a gutter between them, x along the ridges; the entrances and air units on the -x end"""
    x, n = l / 2, round(l / 6)
    X = np.linspace(-x, x, n + 1)
    e = 0.18
    for c in (w / 2, -w / 2):  # the roofs
        y0, y1 = c - w / 2 - (e if c < 0 else 0), c + w / 2 + (e if c > 0 else 0)
        a, b = -x - e, x + e
        r0, r1 = (a + hip, c, top), (b - hip, c, top)
        z = eave
        for q in (
            [(a, y0, z), (b, y0, z), r1, r0],
            [(a, y1, z), (b, y1, z), r1, r0],
            [(a, y0, z), (a, y1, z), r0],
            [(b, y0, z), (b, y1, z), r1],
        ):
            o.face("white", q, (0, c, 0))
        for u in X[1:-1]:  # the seams over the frames
            zr = min(1, (u - a) / hip, (b - u) / hip) * (top - eave) + eave
            for ye in (y0, y1):
                k = (zr - eave) / (top - eave)
                o.beam("offwhite", (u, ye, z + 0.02), (u, ye + (c - ye) * k, zr + 0.02), 0.07, 0.04)
    o.box("grey", -x, x, -0.16, 0.16, eave - 0.06, eave + 0.03)
    for s in (-1, 1):  # the long walls in bays, posts and ballast at every frame
        o.face("white", [(-x, s * w, -0.25), (x, s * w, -0.25), (x, s * w, eave), (-x, s * w, eave)], (0, 0, 1))
        o.face(
            "offwhite",
            [
                (-x - e, s * (w + e), eave - 0.34),
                (x + e, s * (w + e), eave - 0.34),
                (x + e, s * (w + e), eave),
                (-x - e, s * (w + e), eave),
            ],
            (0, 0, eave - 0.2),
        )
        for u in X:
            o.box("offwhite", u - 0.06, u + 0.06, *sorted((s * w, s * (w + 0.07))), -0.2, eave - 0.3)
            o.box("grey", u - 0.4, u + 0.4, *sorted((s * (w + 0.12), s * (w + 0.8))), -0.2, 0.42)
    for s in (-1, 1):  # the end walls
        o.face("white", [(s * x, -w, -0.25), (s * x, w, -0.25), (s * x, w, eave), (s * x, -w, eave)], (0, 0, 1))
        o.face(
            "offwhite",
            [
                (s * (x + e), -w - e, eave - 0.34),
                (s * (x + e), w + e, eave - 0.34),
                (s * (x + e), w + e, eave),
                (s * (x + e), -w - e, eave),
            ],
            (0, 0, eave - 0.2),
        )
        for v in np.linspace(-w, w, 7):
            o.box("offwhite", *sorted((s * x, s * (x + 0.07))), v - 0.06, v + 0.06, -0.2, eave - 0.3)
    f = -x  # the front end: a dark portal, two doors, windows, two air units with their ducts
    o.box("offwhite", f - 1.7, f, 12.2, 16.2, 2.95, 3.15, bottom=True)
    [o.box("dark", f - 1.65, f - 1.45, v - 0.1, v + 0.1, 0, 2.95) for v in (12.35, 16.05)]
    o.box("black", f - 0.06, f, 12.5, 15.9, 0, 2.9)
    for v in (-3.6, -12.4):
        o.box("dark", f - 0.05, f, v - 1.1, v + 1.1, 0, 2.35)
        o.box("glass", f - 0.07, f, v - 1.0, v - 0.05, 0.1, 2.25)
        o.box("glass", f - 0.07, f, v + 0.05, v + 1.0, 0.1, 2.25)
        o.box("steel", f - 1.5, f, v - 1.3, v + 1.3, -0.1, 0.06)
    for v in (9.0, 6.2, 0.8):
        o.box("glass", f - 0.04, f, v - 0.5, v + 0.5, 1.5, 2.4)
    for v in (-6.6, -15.6):
        o.box("blue", f - 3.0, f - 1.1, v - 1.0, v + 1.0, 0.1, 2.0)
        o.box("dark", f - 3.02, f - 3.0, v - 0.8, v + 0.8, 0.5, 1.7)
        o.box("dark", f - 2.9, f - 1.2, v - 0.9, v + 0.9, 2.0, 2.06)
        for d in (-0.45, 0.45):
            o.beam("grey", (f - 1.5, v + d, 2.0), (f - 1.5, v + d, 3.35), 0.5)
            o.beam("grey", (f - 1.5, v + d, 3.12), (f + 0.02, v + d, 3.12), 0.5)
    for u, s in ((-9.0, -1), (12.0, -1), (18.0, 1)):
        o.box("dark", u - 1.1, u + 1.1, *sorted((s * w, s * (w + 0.05))), 0, 2.35)
        o.box("steel", u - 1.3, u + 1.3, *sorted((s * w, s * (w + 1.4))), -0.1, 0.06)  # ways out along the sides
    o.box("dark", x, x + 0.05, -9.0, -5.4, 0, 3.0)
    o.box("steel", x, x + 1.6, -9.2, -5.2, -0.1, 0.06)


def container(o, col="offwhite", l=6.06, w=2.44, h=2.6):
    o.box("dark", -l / 2, l / 2, -w / 2, w / 2, 0, 0.16)
    o.box(col, -l / 2 + 0.02, l / 2 - 0.02, -w / 2 + 0.02, w / 2 - 0.02, 0.16, h)
    for s in (-1, 1):
        [
            o.box(col, u - 0.07, u + 0.07, *sorted((s * (w / 2 - 0.02), s * (w / 2 + 0.025))), 0.24, h - 0.12)
            for u in np.linspace(-l / 2 + 0.35, l / 2 - 0.35, 13)
        ]
    [o.beam("steel", (l / 2 + 0.02, v, 0.25), (l / 2 + 0.02, v, h - 0.1), 0.05) for v in (-0.75, -0.35, 0.35, 0.75)]
    [
        o.box(
            "grey",
            sx * (l / 2 - 0.06) - 0.07,
            sx * (l / 2 - 0.06) + 0.07,
            sy * (w / 2 - 0.05) - 0.07,
            sy * (w / 2 - 0.05) + 0.07,
            0,
            h + 0.02,
        )
        for sx in (-1, 1)
        for sy in (-1, 1)
    ]


def hall(o, d=14.0, w=19.0, h=5.6):
    """the dark event hall, x = the way its front looks: a big screen in the middle, a red name strip, a low pale roof with ribs"""
    x, y = d / 2, w / 2
    o.box("grey", -x - 0.2, x + 3.0, -y - 0.2, y + 0.2, -0.4, 0.18)
    o.box("black", -x, x, -y, y, 0.18, h)
    for s in (-1, 1):
        for u in np.linspace(-x, x, 6):
            o.box("dark", u - 0.06, u + 0.06, *sorted((s * y, s * (y + 0.06))), 0.18, h)
    for v in np.linspace(-y, y, 8):
        o.box("dark", -x - 0.06, -x, v - 0.06, v + 0.06, 0.18, h)
    e, z = 0.45, h + 0.95  # the roof: ridge along x, pale, ribs every 2 m, a white fascia
    for s in (-1, 1):
        o.face("offwhite", [(-x - e, s * (y + e), h + 0.02), (x + e, s * (y + e), h + 0.02), (x + e, 0, z), (-x - e, 0, z)], (0, 0, 0))
        o.face("dark", [(-x - e, s * (y + e), h), (x + e, s * (y + e), h), (x + e, 0, z - 0.03), (-x - e, 0, z - 0.03)], (0, 0, 99))
        o.box("offwhite", -x - e, x + e, *sorted((s * (y + e), s * (y + e - 0.08))), h - 0.22, h + 0.06, bottom=True)
    for s in (-1, 1):
        o.face("black", [(s * x, -y, h), (s * x, y, h), (s * x, 0, z - 0.06)], (0, 0, h))
        [o.beam("silver", (u, s * (y + e), h + 0.05), (u, 0, z + 0.03), 0.10, 0.06) for u in np.linspace(-x - e + 0.05, x + e - 0.05, 8)]
    f = x + 0.10
    o.box("dark", x, f, -3.9, 3.9, 0.95, 5.35)
    printed(o, "hall", [(f + 0.01, -3.75, 1.05), (f + 0.01, 3.75, 1.05), (f + 0.01, 3.75, 5.25), (f + 0.01, -3.75, 5.25)], (0, 0, 3))
    printed(o, "strip", [(x + 0.03, -8.8, 3.6), (x + 0.03, -4.4, 3.6), (x + 0.03, -4.4, 4.42), (x + 0.03, -8.8, 4.42)], (0, 0, 3))
    o.box("dark", x, x + 0.05, 5.2, 7.6, 0.18, 2.7)
    [o.box("glass", x, x + 0.07, a, a + 1.1, 0.26, 2.6) for a in (5.25, 6.45)]
    o.box("offwhite", x, x + 1.4, 4.9, 7.9, 2.85, 2.97, bottom=True)
    o.box("black", x + 0.4, x + 2.4, -3.6, 3.6, 0.18, 0.62)
    [o.box("dark", x + 2.45, x + 2.95, v - 0.3, v + 0.3, 0.18, 0.55) for v in (-3.0, -1.0, 1.0, 3.0)]
    [
        (
            o.beam("steel", (x + 2.5, v, 0.18), (x + 2.5, v, 5.0), 0.3),
            o.beam("steel", (x + 2.5, v, 4.85), (x + 0.1, v, 4.85), 0.22),
            o.box("dark", x + 2.1, x + 2.9, v - 0.4, v + 0.4, 0.18, 0.3),
        )
        for v in (-4.4, 4.4)
    ]
    o.box("dark", -x - 0.05, -x, -1.2, 1.2, 0.18, 2.6)
    [
        (
            o.box("offwhite", -x - 1.3, -x - 0.3, v - 0.7, v + 0.7, 0.18, 1.5),
            o.box("dark", -x - 1.32, -x - 1.3, v - 0.55, v + 0.55, 0.4, 1.3),
        )
        for v in (-6.0, -4.2, 5.0)
    ]


def star(o, R=8.4, r=5.0, low=2.7, mid=3.9, top=6.9, n=6):
    """the white stretched tent: four corners drawn down to raked poles, the edges arched between them, the skin swept up to one mast; a bar and high tables under it"""
    A = np.linspace(0, 2 * np.pi, 33)
    c = np.abs(np.cos(2 * (A - np.pi / 4)))
    k = np.abs(((A / (np.pi / 2)) % 1) - 0.5) * 2  # k: 0 at a corner (45 deg), 1 between two
    rr, zz = R + (r - R) * np.sin(k * np.pi / 2) ** 0.8, low + (mid - low) * np.sin(k * np.pi / 2)
    T = np.linspace(1, 0.02, n + 1)
    P = [[(rr[i] * t * np.cos(A[i]), rr[i] * t * np.sin(A[i]), zz[i] + (top - zz[i]) * (1 - t) ** 1.7) for i in range(33)] for t in T]
    for a, b in zip(P, P[1:]):
        for i in range(32):
            q = [a[i], a[i + 1], b[i + 1], b[i]]
            o.face("white", q, (0, 0, 0))
            o.face("offwhite", [(x, y, z - 0.025) for x, y, z in q], (0, 0, 60))
    o.beam("steel", (0, 0, 0), (0, 0, top + 0.35), 0.11)
    o.box("dark", -0.35, 0.35, -0.35, 0.35, 0, 0.08)
    for a in (np.pi / 4, 3 * np.pi / 4, 5 * np.pi / 4, 7 * np.pi / 4):
        u = np.array([np.cos(a), np.sin(a)])
        o.beam("steel", (*(u * (R - 0.5)), 0), (*(u * R), low + 0.05), 0.09)
        o.beam("dark", (*(u * R), low), (*(u * (R + 1.7)), 0.1), 0.025)
        o.box("grey", *sorted((u[0] * (R + 1.3), u[0] * (R + 2.1))), *sorted((u[1] * (R + 1.3), u[1] * (R + 2.1))), 0, 0.5)
    o.box("black", -2.6, 2.6, 0.9, 1.55, 0, 1.08)
    o.box("wood", -2.7, 2.7, 0.8, 1.65, 1.08, 1.13, bottom=True)
    o.box("black", -2.2, 2.2, 2.7, 3.1, 0, 2.0)
    for x, y in ((-3.4, -1.6), (-1.1, -2.6), (1.4, -2.4), (3.5, -1.2), (-3.9, 1.6), (4.0, 1.8)):
        o.beam("dark", (x, y, 0), (x, y, 1.05), 0.06)
        o.box("offwhite", x - 0.33, x + 0.33, y - 0.33, y + 0.33, 1.05, 1.09, bottom=True)
        o.box("dark", x - 0.24, x + 0.24, y - 0.24, y + 0.24, 0, 0.03)


def poster(o, w=5.0, h=7.4):
    """the tall two-faced poster: x = the way its front looks; a truss frame on ballast"""
    y = w / 2
    z = 0.55
    o.box("dark", -0.16, 0.16, -y, y, z, z + h, bottom=True)
    for s in (-1, 1):
        printed(
            o,
            "poster",
            [
                (s * 0.17, -s * y * 0.985, z + 0.05),
                (s * 0.17, s * y * 0.985, z + 0.05),
                (s * 0.17, s * y * 0.985, z + h - 0.05),
                (s * 0.17, -s * y * 0.985, z + h - 0.05),
            ],
            (0, 0, z + 3),
        )
    for s in (-1, 1):
        v = s * (y + 0.22)
        [o.beam("steel", (a, v + b, 0), (a, v + b, z + h + 0.3), 0.05) for a in (-0.17, 0.17) for b in (-0.14, 0.14)]
        [o.beam("steel", (-0.17, v, 0.3 + i), (0.17, v, 0.8 + i), 0.03) for i in range(int(h))]
        o.box("offwhite", -1.0, -0.35, v - 0.5, v + 0.5, 0, 0.95)
        o.box("offwhite", 0.35, 1.0, v - 0.5, v + 0.5, 0, 0.95)
        o.beam("steel", (-1.0, v, 0.97), (0, v, 3.2), 0.05)
        o.beam("steel", (1.0, v, 0.97), (0, v, 3.2), 0.05)
    o.beam("steel", (0, -y - 0.3, z + h + 0.2), (0, y + 0.3, z + h + 0.2), 0.12)


def flagpole(o, h=9.0, l=2.7, w=1.8):
    o.box("grey", -0.3, 0.3, -0.3, 0.3, 0, 0.14)
    o.beam("offwhite", (0, 0, 0), (0, 0, h), 0.10)
    o.box("silver", -0.08, 0.08, -0.08, 0.08, h, h + 0.14)
    u = np.linspace(0, 1, 6)
    y = 0.28 * np.sin(u * 5.2) * u
    x = 0.06 + u * l
    for i in range(5):
        (ua, va), (ub, vb), (uc, vc), (ud, vd) = uv("flag")
        f = lambda t: ua + (ub - ua) * t
        a, b = u[i], u[i + 1]
        q = [
            (x[i], y[i], h - w - 0.1 - 0.1 * a),
            (x[i + 1], y[i + 1], h - w - 0.1 - 0.1 * b),
            (x[i + 1], y[i + 1], h - 0.1 - 0.1 * b),
            (x[i], y[i], h - 0.1 - 0.1 * a),
        ]
        t = [(f(a), va), (f(b), va), (f(b), vc), (f(a), vc)]
        m = (sum(p[0] for p in q) / 4, sum(p[1] for p in q) / 4, h - 1)
        o.face("red", q, (m[0], m[1] + 3, m[2]), key="bpad", uv=t)
        o.face("red", q, (m[0], m[1] - 3, m[2]), key="bpad", uv=[(ua + ub - p, v) for p, v in t])


def board(o, k, w=1.15, h=2.9):
    o.box("grey", -0.3, 0.3, -w / 2 - 0.15, w / 2 + 0.15, 0, 0.10)
    o.box("offwhite" if k == "totem" else "blue", -0.13, 0.13, -w / 2, w / 2, 0.10, h)
    for s in (-1, 1):
        printed(
            o,
            k,
            [
                (s * 0.135, -s * w / 2, 0.12),
                (s * 0.135, s * w / 2, 0.12),
                (s * 0.135, s * w / 2, h - 0.02),
                (s * 0.135, -s * w / 2, h - 0.02),
            ],
            (0, 0, 1),
        )


TENT = ((-85.06, -42.6), 70.8)  # middle and heading of the two marquees (their near corner off T3 at -111.0, -62.2)


def build(B, m):
    O = lambda c, deg, z=0.0: Obj(B, m, c, deg, z)
    h = np.radians(TENT[1])
    U, V = np.array([np.cos(h), np.sin(h)]), np.array([-np.sin(h), np.cos(h)])
    T = lambda x, y: tuple(np.array(TENT[0]) + x * U + y * V)
    big_tent(O(*TENT))
    hoarding(B, m, [T(-31.2, 10.6), T(-31.2, -21.6), T(-14.0, -21.6)], 1.9)
    hoarding(B, m, [T(29.0, 21.2), T(-29.6, 21.2), T(-29.6, 17.4)], 1.9, "dark")
    container(O(T(32.6, 13.6), TENT[1] + 90))
    container(O(T(32.6, 6.4), TENT[1] + 90), "grey")
    [toilet(O(T(31.0, y), TENT[1])) for y in (0.2, -1.2, -2.6)]
    star(O((-73.5, -138.0), 13.2))
    pagoda(O((-66.4, -151.6), 13.2), 4.2, 2.5, 4.6)
    poster(O((-93.3, -133.0), 195.7))
    flagpole(O((-91.4, -128.2), 40.0))
    flagpole(O((-90.6, -125.2), 40.0))
    board(O((-94.4, -97.2), 200.0), "totem")
    board(O((-92.4, -99.4), 200.0), "blue")
    for c in ((-121.6, -84.0), (-123.6, -117.5), (-123.2, -151.0)):
        street_lamp(O(c, 10.0), 7.4, (1,), 0.9)
