"""What stands in the paddock's yard on race weekend besides vehicles and cases (props.py): the event tents at its far corner, a camera lift, two red marquees with their tables, the dirt tip beyond T8 (yard_tip.py),
the site fence across the yard. 2024 race film 53-58 s and sprint film 322-327 s; tents from the walk (458-466 s) and the aerial."""

import numpy as np, frame as FR
import raceweek as RW, yard_tip as YT


def _work(p):
    return np.linalg.solve(FR.MM, np.asarray(p, float) - FR.MC)


def tent(B, m, c, deg, l, w, eave, ridge):
    a, b = _work(c), _work((c[0] + np.cos(np.radians(deg)), c[1] + np.sin(np.radians(deg))))
    d = b - a
    B.marquee(m, a, np.degrees(np.arctan2(d[1], d[0])), l_=l, w_=w, eave=eave, ridge=ridge)
    o = RW.Obj(B, m, c, deg)
    n = max(2, round(l / 5.0))
    for k in range(n + 1):  # the frame shows through: a leg and its foot plate every five metres, a clear window in every second bay
        x = -l / 2 + l * k / n
        for s in (-1, 1):
            y = s * w / 2
            o.box("offwhite", x - 0.06, x + 0.06, min(y, y + s * 0.035), max(y, y + s * 0.035), 0.0, eave - 0.05)
            o.box("grey", x - 0.16, x + 0.16, min(y - s * 0.02, y + s * 0.2), max(y - s * 0.02, y + s * 0.2), 0, 0.03)
        if k < n and k % 2 == 0:
            for s in (-1, 1):
                y = s * w / 2
                o.box("glass", x + 1.1, x + l / n - 1.1, min(y, y + s * 0.015), max(y, y + s * 0.015), 0.9, 2.3)
    for s in (-1, 1):
        x = s * l / 2
        o.box("offwhite", min(x, x + s * 0.03), max(x, x + s * 0.03), -1.6, 1.6, 0, 2.7)
        o.box("grey", min(x, x + s * 0.04), max(x, x + s * 0.04), -0.015, 0.015, 0.05, 2.65)


def gazebo(o, col="red", a=3.0, eave=2.15, top=3.05):
    h = a / 2
    C = [(-h, -h), (h, -h), (h, h), (-h, h)]
    [o.box("steel", x - 0.025, x + 0.025, y - 0.025, y + 0.025, 0, eave) for x, y in C]
    for (x0, y0), (x1, y1) in zip(C, C[1:] + C[:1]):
        q = [(x0, y0, eave), (x1, y1, eave), (0, 0, top)]
        o.face(col, q, (0, 0, 0))
        o.face("maroon" if col == "red" else col, [(x, y, z - 0.015) for x, y, z in q], (0, 0, 30))
        q = [(x0, y0, eave - 0.22), (x1, y1, eave - 0.22), (x1, y1, eave), (x0, y0, eave)]
        o.face(col, q, (0, 0, eave))
        o.face(col, [(x * 0.99, y * 0.99, z) for x, y, z in q], (x0 * 9 + x1 * 9, y0 * 9 + y1 * 9, eave))
    o.box("white", -0.9, 0.9, -0.4, 0.4, 0.70, 0.74, bottom=True)
    [o.beam("steel", (x, y, 0), (x, y, 0.70), 0.03) for x in (-0.8, 0.8) for y in (-0.32, 0.32)]
    for x, y in ((-0.5, 0.85), (0.4, 0.9), (0.1, -0.9)):
        o.box("red", x - 0.21, x + 0.21, y - 0.21, y + 0.21, 0.42, 0.46, bottom=True)
        o.box("red", x - 0.21, x + 0.21, y + (0.18 if y > 0 else -0.21), y + (0.21 if y > 0 else -0.18), 0.46, 0.84)
        [o.beam("steel", (x + i * 0.18, y + j * 0.18, 0), (x + i * 0.18, y + j * 0.18, 0.42), 0.025) for i in (-1, 1) for j in (-1, 1)]


def lift(o, h=9.2):
    """a scissor lift with a camera and an aerial on its platform"""
    o.box("orange", -1.25, 1.25, -0.6, 0.6, 0.28, 0.75)
    [o.wheel(x, y, 0.24, 0.2, 10) for x in (-0.9, 0.9) for y in (-0.55, 0.55)]
    n = 7
    st = (h - 0.85) / n
    for i in range(n):
        for y in (-0.42, 0.42):
            for s in (-1, 1):
                o.beam("steel", (-1.05 * s, y, 0.8 + i * st), (1.05 * s, y, 0.8 + (i + 1) * st), 0.05, 0.11)
    o.box("orange", -1.3, 1.3, -0.65, 0.65, h - 0.05, h + 0.08, bottom=True)
    for z in (0.55, 1.1):
        [
            o.beam("orange", a, b, 0.045)
            for a, b in (
                ((-1.28, -0.63, h + z), (1.28, -0.63, h + z)),
                ((-1.28, 0.63, h + z), (1.28, 0.63, h + z)),
                ((-1.28, -0.63, h + z), (-1.28, 0.63, h + z)),
                ((1.28, -0.63, h + z), (1.28, 0.63, h + z)),
            )
        ]
    [o.beam("orange", (x, y, h), (x, y, h + 1.1), 0.045) for x in (-1.28, 0, 1.28) for y in (-0.63, 0.63)]
    o.beam("dark", (0.4, 0, h), (0.4, 0, h + 1.25), 0.07)
    o.box("black", 0.0, 0.85, -0.13, 0.13, h + 1.25, h + 1.55)
    o.beam("steel", (-1.1, 0.4, h), (-1.1, 0.4, h + 4.0), 0.05)
    o.box("offwhite", -1.2, -1.0, 0.33, 0.47, h + 3.6, h + 4.0)


def site_fence(B, m, a, b, h=2.0):
    a, b = np.array(a, float), np.array(b, float)
    L = np.linalg.norm(b - a)
    n = round(L / 3.0)
    deg = np.degrees(np.arctan2(*(b - a)[::-1]))
    for i in range(n):
        o = RW.Obj(B, m, a + (b - a) * (i + 0.5) / n, deg)
        w = L / n / 2
        [o.beam("steel", (x, 0, 0), (x, 0, h), 0.05) for x in (-w + 0.04, w - 0.04)]
        [o.beam("steel", (-w, 0, z), (w, 0, z), 0.035) for z in (0.12, h - 0.02)]
        [o.box("steel", x - 0.006, x + 0.006, -0.006, 0.006, 0.12, h) for x in np.linspace(-w + 0.3, w - 0.3, 9)]
        o.box("grey", -w - 0.32, -w + 0.32, -0.12, 0.12, 0, 0.13)


def yard_hut(o, l=18.4, w=13.6, h=3.85):
    """the flat-roofed service building in the yard behind the T12 stand (sprint 2024 from the air, satellite): a wide white roof far over plain grey walls, louvred doors along the porch on its east side, windows to the yard, a door and vents at the back"""
    a, b = l / 2 - 1.4, w / 2 - 1.4
    o.box("grey", -l / 2 + 0.5, l / 2 + 2.9, -w / 2 + 0.5, w / 2 - 0.5, -0.6, 0.12)
    o.box("pale", -a, a, -b, b, 0.12, h, bottom=False)
    o.box("offwhite", -l / 2, l / 2, -w / 2, w / 2, h, h + 0.38, bottom=True, top="white")
    [
        o.box("offwhite", *q, h + 0.38, h + 0.50)
        for q in (
            (-l / 2, l / 2, -w / 2, -w / 2 + 0.16),
            (-l / 2, l / 2, w / 2 - 0.16, w / 2),
            (-l / 2, -l / 2 + 0.16, -w / 2 + 0.16, w / 2 - 0.16),
            (l / 2 - 0.16, l / 2, -w / 2 + 0.16, w / 2 - 0.16),
        )
    ]
    o.box("offwhite", l / 2 - 0.02, l / 2 + 2.9, -w / 2 + 0.3, w / 2 - 0.3, h - 0.62, h - 0.50, bottom=True)
    [o.box("offwhite", l / 2 + 2.6, l / 2 + 2.72, y - 0.06, y + 0.06, 0.12, h - 0.62) for y in np.linspace(-w / 2 + 0.6, w / 2 - 0.6, 5)]

    def slats(x0, x1, y0, y1, z0, z1, ax):  # a louvred door: a dark field with pale slats, in a frame
        o.box("dark", x0, x1, y0, y1, z0, z1, bottom=True)
        n = int((z1 - z0) / 0.24)
        for k in range(n):
            z = z0 + 0.10 + k * 0.24
            o.box(
                "grey",
                *((x0 - 0.02, x1 + 0.03, y0 + 0.06, y1 - 0.06) if ax else (x0 + 0.06, x1 - 0.06, y0 - 0.02, y1 + 0.03)),
                z,
                z + 0.12,
                bottom=True,
            )

    for y in np.linspace(-b + 1.3, b - 1.3, 4):
        slats(a - 0.02, a + 0.03, y - 1.05, y + 1.05, 0.16, 2.75, True)
        o.box("offwhite", a - 0.02, a + 0.06, y - 1.13, y + 1.13, 2.75, 2.84, bottom=True)
    for x in np.linspace(-a + 1.7, a - 1.7, 5):
        for s in (-1, 1):
            Y = sorted((s * (b - 0.02), s * (b + 0.03)))
            (
                o.box("glass", x - 0.75, x + 0.75, *Y, 1.25, 2.55, bottom=True),
                o.box("offwhite", x - 0.83, x + 0.83, *sorted((s * (b - 0.02), s * (b + 0.09))), 1.17, 1.25, bottom=True),
            ) if x or s > 0 else o.box("steel", x - 0.5, x + 0.5, *Y, 0.12, 2.3)
    o.box("steel", -a - 0.03, -a + 0.02, -0.55, 0.55, 0.12, 2.3)
    [o.box("dark", -a - 0.03, -a + 0.02, y - 0.45, y + 0.45, 2.6, 3.1, bottom=True) for y in (-3.4, 3.4)]
    [o.box("grey", x - 0.5, x + 0.5, y - 0.4, y + 0.4, h + 0.38, h + 1.05) for x, y in ((-4.6, 2.2), (-3.0, 2.2), (4.8, -2.6))]


def build(B, m):
    yard_hut(RW.Obj(B, m, (-27.5, 498.5), 0.0))
    P = [(-7.4, 532.4), (-10.8, 508.0), (-9.4, 500.9), (28.0, 501.4), (56.0, 501.0)]
    [site_fence(B, m, a, b, 1.7) for a, b in zip(P, P[1:])]
    tent(B, m, (285.2, 3.5), 102.1, 73.7, 12.0, 3.4, 5.6)  # stands there all year: aerial
    tent(B, m, (231.8, 34.6), 12.6, 20.0, 9.0, 3.5, 6.0)
    tent(B, m, (251.4, 37.4), 102.6, 15.0, 10.0, 3.5, 6.2)  # race weekend 2024
    O = lambda c, d: RW.Obj(B, m, c, d)
    lift(O((252.0, 22.0), 14.0))
    RW.canopy4(O((235.5, 428.3), 125.3), 1.6, 2.3, 2.3)
    RW.shade(O((233.0, 426.9), 20.0), r=1.15, h=2.3, table=False)
    RW.shade(O((232.3, 428.3), 60.0), r=1.1, h=2.2)
    [RW.cabinet(O(c, 125.3), "orange", 0.6, 0.6, 0.95) for c in ((237.2, 426.9), (236.5, 426.4))]
    RW.toilet(
        O((249.9, 405.1), 35.3)
    )  # the marshals' white roof between the two low walls, two sunshades and orange drums beside it (sprint film, lap 1)
    gazebo(O((117.4, 178.8), 18.0))
    gazebo(O((115.4, 175.2), 22.0))
    YT.build(B, m)
    site_fence(B, m, (93.6, 162.4), (112.6, 173.2))
    RW.toilet(O((128.4, 128.6), 105.0))
    RW.gen_truck(O((186.8, 92.8), 163.0))
