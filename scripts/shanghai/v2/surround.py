"""What stands on the land south and west of the main straight and T1: the white event tents of the race weekend on the plaza, the esplanade and in the round car park, street and path lamps, railings along the quays and
over the streams, benches, a few kiosks. Places in true metres off the 2025 aerial and the map; (s, l) = along and across the main straight. Called by buildings.py, coloured from raceweek.py's sheet."""

import numpy as np
from raceweek import Obj

O_, E_, L_ = np.array([270.5704, -134.2047]), np.array([-0.97355943, -0.22843388]), np.array([0.22843388, -0.97355943])
G = lambda s, l: O_ + s * E_ + l * L_
STRAIGHT = 13.2  # the heading of everything square to the main straight
RING = np.array([187.0, -556.0])  # the round car park's middle


def marquee(o, l, w, eave=3.2, bay=5.0, rise=0.20, open_=False):
    """a frame tent with a ridge along x: white walls in bays with windows, the roof's edge standing out, a door at one end, ballast at its feet"""
    x, y, top = l / 2, w / 2, eave + w * rise
    n = max(2, round(l / bay))
    X = np.linspace(-x, x, n + 1)
    e = 0.22
    for sg in (-1, 1):
        o.face(
            "white", [(-x - e, sg * (y + e), eave - 0.05), (x + e, sg * (y + e), eave - 0.05), (x + e, 0, top), (-x - e, 0, top)], (0, 0, 0)
        )
        o.face(
            "offwhite",
            [
                (-x - e, sg * (y + e), eave - 0.30),
                (x + e, sg * (y + e), eave - 0.30),
                (x + e, sg * (y + e), eave - 0.05),
                (-x - e, sg * (y + e), eave - 0.05),
            ],
            (0, 0, eave),
        )
        for i, (a, b) in enumerate(zip(X, X[1:])):
            yy = sg * y
            m = (0, 0, 1.0)
            if open_:
                continue
            o.face("white", [(a, yy, 0), (b, yy, 0), (b, yy, eave), (a, yy, eave)], m)
            if i % 3 != 1:
                o.face(
                    "glass",
                    [
                        (a + 0.7, yy + sg * 0.02, 1.0),
                        (b - 0.7, yy + sg * 0.02, 1.0),
                        (b - 0.7, yy + sg * 0.02, 2.3),
                        (a + 0.7, yy + sg * 0.02, 2.3),
                    ],
                    m,
                )
        for a in X:
            o.box("steel", a - 0.07, a + 0.07, sg * y - 0.07 + sg * 0.05, sg * y + 0.07 + sg * 0.05, 0, eave - 0.05)
            o.box("grey", a - 0.35, a + 0.35, *sorted((sg * (y + 0.15), sg * (y + 0.85))), 0, 0.34)
    for sg in (-1, 1):
        xx = sg * x
        g = [(xx, -y, 0), (xx, y, 0), (xx, y, eave), (xx, 0, top - 0.05), (xx, -y, eave)]
        o.face("white", g, (0, 0, 1.0))
        o.face(
            "dark" if sg > 0 else "glass",
            [(xx + sg * 0.02, -1.5, 0.02), (xx + sg * 0.02, 1.5, 0.02), (xx + sg * 0.02, 1.5, 2.45), (xx + sg * 0.02, -1.5, 2.45)],
            (0, 0, 1.0),
        )
        o.box("offwhite", *sorted((xx, xx + sg * 1.3)), -1.8, 1.8, 2.5, 2.62, bottom=True)
    if open_:
        o.face("offwhite", [(-x, -y, eave - 0.06), (x, -y, eave - 0.06), (x, y, eave - 0.06), (-x, y, eave - 0.06)], (0, 0, 99))
    for a in X[1:-1]:
        o.beam("offwhite", (a, -y - e, eave - 0.02), (a, 0, top + 0.03), 0.06)
        o.beam("offwhite", (a, y + e, eave - 0.02), (a, 0, top + 0.03), 0.06)


def street_lamp(o, h=9.0, arms=(1,), reach=1.9):
    o.box("grey", -0.22, 0.22, -0.22, 0.22, 0, 0.16)
    o.beam("offwhite", (0, 0, 0), (0, 0, h * 0.55), 0.17)
    o.beam("offwhite", (0, 0, h * 0.55), (0, 0, h), 0.11)
    for a in arms:
        o.beam("offwhite", (0, 0, h - 0.05), (a * reach, 0, h + 0.32), 0.075)
        o.box("steel", *sorted((a * (reach - 0.15), a * (reach + 0.62))), -0.13, 0.13, h + 0.28, h + 0.40)
        o.box("lamp", *sorted((a * reach, a * (reach + 0.5))), -0.1, 0.1, h + 0.265, h + 0.279, bottom=True)


def tall_lamp(o, h=11.5):
    """a tall lamp of the plaza: a slim mast with a square white plate on top that a floodlight on an arm half way up shines at"""
    o.box("grey", -0.34, 0.34, -0.34, 0.34, 0, 0.10)
    o.beam("offwhite", (0, 0, 0), (0, 0, h * 0.45), 0.20)
    o.beam("offwhite", (0, 0, h * 0.45), (0, 0, h), 0.13)
    o.box("white", -1.25, 1.25, -1.25, 1.25, h, h + 0.07, bottom=True)
    [o.beam("offwhite", (0, 0, h - 0.55), (a * 0.85, b * 0.85, h + 0.01), 0.045) for a in (-1, 1) for b in (-1, 1)]
    z = h * 0.45
    o.beam("offwhite", (0, 0, z), (1.25, 0, z + 0.10), 0.07)
    o.beam("offwhite", (0, 0, z - 0.55), (0.9, 0, z + 0.06), 0.045)
    o.box("steel", 1.05, 1.55, -0.22, 0.22, z + 0.12, z + 0.40, bottom=True)
    o.box("lamp", 1.10, 1.50, -0.17, 0.17, z + 0.40, z + 0.415)


def stone_block(o, l=1.12):
    o.box("cream", -l / 2, l / 2, -0.24, 0.24, 0.06, 0.46, bottom=True)
    o.box("grey", -l / 2 + 0.10, l / 2 - 0.10, -0.17, 0.17, 0, 0.06)


def path_lamp(o, h=4.3):
    o.box("dark", -0.2, 0.2, -0.2, 0.2, 0, 0.12)
    o.beam("dark", (0, 0, 0), (0, 0, h), 0.10)
    o.box("cream", -0.17, 0.17, -0.17, 0.17, h, h + 0.42)
    o.box("dark", -0.24, 0.24, -0.24, 0.24, h + 0.42, h + 0.50, bottom=True)


def bench(o):
    for a in (-0.75, 0.75):
        o.box("grey", a - 0.06, a + 0.06, -0.22, 0.22, 0, 0.42)
    o.box("wood", -1.0, 1.0, -0.25, 0.25, 0.42, 0.49, bottom=True)


def bollard(o):
    o.box("dark", -0.09, 0.09, -0.09, 0.09, 0, 0.82)
    o.box("offwhite", -0.095, 0.095, -0.095, 0.095, 0.62, 0.72)


def kiosk(o, col="navy"):
    """a sales booth: a counter with a flap on one long side"""
    o.box("dark", -2.0, 2.0, -1.25, 1.25, 0, 0.12)
    o.box(col, -2.0, 2.0, -1.25, 1.25, 0.12, 2.65)
    o.box("offwhite", -2.1, 2.1, -1.35, 1.35, 2.65, 2.77, bottom=True)
    o.box("black", -1.6, 1.6, -1.27, -1.25, 1.05, 2.1)
    o.box("steel", -1.7, 1.7, -1.55, -1.25, 0.98, 1.05, bottom=True)
    o.face("white", [(-1.7, -1.27, 2.2), (1.7, -1.27, 2.2), (1.7, -2.3, 2.5), (-1.7, -2.3, 2.5)], (0, 0, 0))
    o.face("offwhite", [(-1.7, -1.27, 2.19), (1.7, -1.27, 2.19), (1.7, -2.3, 2.49), (-1.7, -2.3, 2.49)], (0, 0, 99))
    o.box("dark", 1.99, 2.01, -0.4, 0.5, 0.15, 2.15)


def rail(B, m, P, h=1.08, step=2.2, col="steel"):
    """a railing of posts and three bars along a line"""
    P = np.asarray(P, float)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = max(1, round(u[-1] / step))
    Q = np.stack([np.interp(np.linspace(0, u[-1], n + 1), u, P[:, k]) for k in (0, 1)], 1)
    for i, (a, b) in enumerate(zip(Q, Q[1:])):
        o = Obj(B, m, a, np.degrees(np.arctan2(*(b - a)[::-1])))
        l = np.linalg.norm(b - a)
        z = B.ground(*B.local(b[None])[0]) - o.g
        o.beam(col, (0, 0, -0.1), (0, 0, h), 0.055)
        for q, w in ((h, 0.06), (h * 0.66, 0.032), (h * 0.33, 0.032)):
            o.beam(col, (0, 0, q), (l, 0, q + z), w)


def build(B, m):
    O = lambda c, deg, z=0.0: Obj(B, m, c, deg, z)
    # the plaza behind the main stand
    marquee(O((132.5, -311.0), STRAIGHT), 34, 24, 4.6, 5.67, 0.17)
    marquee(O((113.5, -297.5), STRAIGHT), 12, 5, 3.0, 4.0)
    marquee(O((140.5, -291.5), STRAIGHT), 12, 5, 3.0, 4.0)
    for c, l, w in (
        ((0.5, -312.5), 12, 11),
        ((14.0, -309.5), 12, 11),
        ((28.0, -304.5), 13, 7),
        ((262.0, -250.0), 13, 13),
        ((275.8, -246.5), 13, 13),
        ((168.0, -279.0), 22, 8),
        ((191.0, -271.5), 18, 8),
        ((209.5, -266.5), 12, 8),
    ):
        marquee(O(c, STRAIGHT), l, w, 3.2)
    for s, l, c in (
        (182.0, 96.0, "navy"),
        (174.5, 96.0, "red"),
        (96.0, 92.0, "teal"),
        (88.5, 92.0, "navy"),
        (262.0, 100.0, "red"),
        (269.5, 100.0, "teal"),
    ):
        kiosk(O(G(s, l), STRAIGHT), c)
    # the esplanade behind the T1 stand and its service road
    for c, l, w in (
        ((-310.0, -353.5), 25, 14),
        ((-253.0, -338.5), 11, 9),
        ((-240.0, -335.5), 11, 9),
        ((-186.0, -320.0), 17, 17),
        ((-275.5, -384.0), 12, 12),
        ((-276.0, -372.0), 16, 6),
    ):
        marquee(O(c, STRAIGHT), l, w, 3.4)
    for s in (520.0, 528.0, 536.0):
        kiosk(O(G(s, 111.5), STRAIGHT + 180), ("teal", "navy", "red")[int(s) % 3])
    # the race weekend's tents in the round car park, square to its circles
    for r, a, l, w in (
        (196, 122.5, 16, 8),
        (196, 126, 16, 8),
        (196, 129.5, 16, 8),
        (196, 133, 16, 8),
        *((199, a, 13, 7) for a in (143, 146.5, 150, 153.5, 157, 160.5)),
    ):
        marquee(O(RING + r * np.array([np.cos(np.radians(a)), np.sin(np.radians(a))]), a), l, w, 3.2)
    marquee(O((127.0, -431.0), 27.0), 38, 14, 4.2, 5.4)
    marquee(O((62.0, -470.0), 68.0), 22, 14, 3.8)
    # lamps: two-armed along the plaza's trees, single along the avenue, low ones on the paths and the esplanade
    for s in (29.5, 55.5, 82.0, 107.5, 134.0, 216.0, 242.0, 268.0, 293.5, 320.0):
        tall_lamp(O(G(s, 129.4), STRAIGHT + 90))
    for a, b in (
        ((300.4, -214.6), (291.4, -252.0)),
        ((-53.2, -297.9), (-36.0, -322.4)),
    ):  # a row of low stone blocks across the field at either end
        a, b = np.array(a), np.array(b)
        l = np.linalg.norm(b - a)
        [stone_block(O(a + (b - a) * t / l, np.degrees(np.arctan2(*(b - a)[::-1])))) for t in np.arange(0.8, l - 0.5, 1.42)]
    for s in np.arange(-22, 350, 24.4):
        path_lamp(O(G(s, 78.4), STRAIGHT))
    for s in np.arange(468, 624, 19.5):
        path_lamp(O(G(s, 126.2), STRAIGHT))
        bench(O(G(s + 9.7, 126.4), STRAIGHT))
    for s in np.r_[np.arange(36, 150, 19.0), np.arange(214, 326, 19.0)]:
        bench(O(G(s, 127.6), STRAIGHT))
    for a in range(-20, 172, 10):
        d = np.array([np.cos(np.radians(a)), np.sin(np.radians(a))])
        street_lamp(O(RING + 224.6 * d, a + 180), 9.5)
    av = np.array(
        [
            (-26.1, -427.2),
            (-75.0, -444.0),
            (-122.3, -455.2),
            (-181.0, -461.0),
            (-231.3, -458.6),
            (-290.4, -448.5),
            (-322.7, -438.3),
            (-351.1, -423.7),
            (-378.7, -405.5),
            (-420.9, -369.1),
            (-457.2, -322.1),
            (-479.6, -281.1),
            (-494.4, -239.3),
            (-503.3, -201.2),
            (-507.8, -165.6),
            (-511.5, -115.3),
        ]
    )
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(av, axis=0), axis=1))]
    for t in np.arange(12, u[-1], 34.0):
        p, q = (np.array([np.interp(t + k, u, av[:, i]) for i in (0, 1)]) for k in (-1, 1))
        d = (q - p) / np.linalg.norm(q - p)
        n = np.array([-d[1], d[0]])
        c = (p + q) / 2
        if np.hypot(*(c - (-366, -414))) > 20 and np.hypot(*(c - (-122, -455))) > 12:
            street_lamp(O(c + n * 7.6, np.degrees(np.arctan2(*(-n)[::-1]))), 9.5)
    # railings: along the quays, beside the paths where they cross the water
    rail(B, m, [G(26.4, 139.3), G(152.6, 139.3)])
    rail(B, m, [G(204.4, 138.1), G(331.0, 138.1)])
    rail(B, m, [G(479.0, 134.9), G(618.0, 134.9)])
    for P in (
        [(-20.6, -371.2), (-14.4, -378.0)],
        [(-11.0, -363.8), (-5.5, -369.3)],
        [(-116.6, -404.0), (-117.8, -412.0)],
        [(-106.6, -402.6), (-107.8, -411.0)],
        [(278.3, -300.4), (281.6, -289.2)],
        [(286.6, -303.2), (290.0, -292.0)],
        [(-157.3, -400.0), (-159.8, -408.4)],
        [(-164.6, -398.0), (-167.2, -406.4)],
    ):
        rail(B, m, P, 1.1, 2.0, "white")
    for s in np.arange(207.0, 153.0, -2.2):
        bollard(O(G(s, 142.5), STRAIGHT))
