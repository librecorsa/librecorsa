"""Where vehicles stand in race week (true metres). A row: (from, to, places, degrees the cars stand off the row's line, kinds or None = a mix of cars, share of places taken). A single one: [x, y, heading, kind]."""

DARK = ("sedan", "suv", "suv", "van")
LOTS = {
    "t2": [
        ((-126.0, -157.0), (-125.0, -174.0), 7, 90, None, 1.0),
        ((-120.2, -160.0), (-119.2, -176.0), 6, 90, DARK, 0.85),
        [-118.0, -96.0, 200.0, "van"],
        [-110.0, -107.0, 188.0, "van"],
        [-123.5, -102.0, 192.0, "sedan"],
        [-117.0, -141.0, 20.0, "van"],
        [-236.4, -228.4, 8.0, "suv"],
    ],
    "t1stand": [
        [-205.0, -292.0, 194.0, "van"],
        [-223.0, -296.2, 13.0, "van"],
        [-118.7, -265.3, 100.0, "van"],
        [-125.2, -266.9, 101.0, "suv"],
        [-128.0, -267.4, 99.0, "sedan"],
    ],
}
LOTS["t1wall"] = [
    [-72.6, -233.9, 193.7, "van"],
    [-82.3, -235.75, 193.2, "suv", dict(c=(0.02, 0.021, 0.024))],
    [-71.7, -236.5, 194.7, "suv", dict(c=(0.06, 0.062, 0.068))],
]  # by the way in before T1: the white van and two dark cars, noses to the corner (opening lap 2024 from the air)
# ---- the car parks south and west: rows as the bays are painted
import math

_G = lambda s, l: (270.5704 - 0.97355943 * s + 0.22843388 * l, -134.2047 - 0.22843388 * s - 0.97355943 * l)
_R = lambda r, a: (187.0 + r * math.cos(math.radians(a)), -556.0 + r * math.sin(math.radians(a)))


def _side(a, b, off, turn, fill, kinds=None, every=2.6):
    """a row beside the line a-b, `off` m to its left; cars square to it"""
    d = (b[0] - a[0], b[1] - a[1])
    l = math.hypot(*d)
    n = (-d[1] / l * off, d[0] / l * off)
    return ((a[0] + n[0], a[1] + n[1]), (b[0] + n[0], b[1] + n[1]), max(1, int(l / every)), turn, kinds, fill)


_at = lambda s, l, turn, kind: [*_G(s, l), turn, kind]
# round the green tent before the T1 stand (s 409.6 to 429, 27 to 34 m out) nothing is parked in it, under it or in the wire fence: four cars before its long side, clear of the camera mast, two behind the fence, the rest in the bays
_tent = [
    _at(403.0, 30.5, -77, "van"),
    _at(405.6, 30.3, -78, "sedan"),
    _at(418.4, 23.5, 104, "suv"),
    _at(421.0, 23.7, -77, "sedan"),
    _at(423.6, 23.4, 103, "hatchback"),
    _at(426.1, 23.6, -78, "suv"),
    _at(434.1, 28.3, -76, "hatchback"),
    _at(406.3, 52.1, -77, "suv"),
    _at(434.6, 42.6, 103, "sedan"),
    _at(431.7, 28.4, -77, "van"),
    _at(436.6, 28.4, 102, "van"),
    _at(439.2, 28.4, -76, "sedan"),
    _at(441.7, 28.6, -77, "suv"),
]
LOTS["back"] = [
    _tent,
    (_G(405, 52.0), _G(443, 52.0), 15, 90, None, 0.85),
    (_G(431, 42.7), _G(443, 42.7), 5, 90, None, 0.9),
    (_G(405, 42.7), _G(416, 42.7), 4, 90, DARK, 1.0),
]
_we = [(-444.2, -1.9), (-446.9, -11.7), (-449.2, -24.0), (-453.0, -35.4), (-460.0, -51.7), (-467.8, -70.4), (-477.9, -94.2)]
_ee = [(-426.3, -4.4), (-428.5, -18.3), (-432.8, -33.9), (-441.1, -51.7), (-449.6, -69.2)]
LOTS["upper"] = (
    [_side(a, b, 2.6, 90, f) for (a, b), f in zip(zip(_we, _we[1:]), (0.2, 0.3, 0.5, 0.55, 0.6, 0.6))]
    + [_side(a, b, -2.6, 90, f) for (a, b), f in zip(zip(_ee, _ee[1:]), (0.2, 0.3, 0.4, 0.5))]
    + [_side((-451.4, -72.2), (-459.2, -92.9), -2.5, 90, 0.6)]
)  # along the walk
_ais = [
    ((-583, -1), (-628, -30)),
    ((-573, -17), (-618, -46)),
    ((-563, -32), (-609, -61)),
    ((-554, -47), (-599, -76)),
    ((-544, -62), (-589, -92)),
    ((-537, -79), (-580, -107)),
    ((-531, -97), (-570, -122)),
    ((-528, -116), (-561, -137)),
    ((-526, -136), (-552, -152)),
]
LOTS["west"] = [_side(a, b, o, 90, f) for (a, b), f in zip(_ais, (0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.8, 0.8)) for o in (5.4, -5.4)]
LOTS["ring"] = (
    [
        (_R(r, a), _R(r, a - 7.4), int(r * 7.4 / 57.3 / 2.75), 90, None, f)
        for r, f in ((158.5, 0.7), (164.5, 0.7), (177.0, 0.6), (183.0, 0.55), (195.5, 0.45), (201.5, 0.5))
        for a in (94, 86, 78, 70, 60, 52, 44, 36)
    ]
    + [
        (_R(r, a), _R(r, a - 7.4), int(r * 7.4 / 57.3 / 2.75), 90, None, f)
        for r, f in ((158.5, 0.5), (164.5, 0.4))
        for a in (140, 132, 124)
    ]
    + [(_R(128, 60), _R(128, 50), 7, 90, ("bus",), 1.0), (_R(128, 44), _R(128, 34), 7, 90, ("bus",), 0.9)]
)
# ---- the paddock's car park behind the garden, packed with white cars and vans (2024 helicopter shots); trucks and coaches along its far side
_pk = [
    ((-38.8, -7.8), (-35.4, -18.9)),
    ((-29.2, -2.6), (-25.2, -15.8)),
    ((-24.8, -0.2), (-21.0, -12.6)),
    ((-15.4, 5.2), (-12.1, -5.4)),
    ((-10.9, 7.7), (-7.8, -2.2)),
    ((-1.6, 13.5), (1.2, 4.3)),
    ((11.9, 22.8), (14.7, 13.4)),
    ((16.2, 26.0), (19.1, 16.2)),
    ((25.1, 33.1), (28.5, 21.8)),
    ((29.2, 36.7), (32.9, 24.3)),
    ((37.8, 45.1), (42.4, 29.7)),
    ((41.7, 49.3), (46.8, 32.3)),
    ((50.0, 58.5), (56.3, 37.7)),
    ((53.8, 63.1), (60.8, 40.0)),
    ((61.7, 73.7), (70.4, 44.8)),
    ((65.2, 79.2), (75.1, 46.8)),
    ((72.5, 91.7), (85.0, 50.6)),
    ((75.9, 97.9), (89.7, 52.1)),
    ((82.6, 112.4), (100.1, 54.5)),
    ((85.2, 120.9), (105.0, 55.5)),
    ((90.9, 138.7), (115.5, 57.4)),
    ((93.6, 147.0), (120.6, 57.9)),
    ((104.7, 147.0), (131.6, 58.0)),
    ((109.9, 147.0), (137.0, 57.6)),
    ((121.0, 147.0), (148.3, 56.8)),
    ((126.2, 147.0), (153.6, 56.5)),
    ((137.3, 147.0), (153.3, 94.0)),
]
WHITE = ("van", "suv", "sedan", "hatchback", "van")
_pk = [(a, b) for a, b in _pk if a[0] < 85.0]  # east of these the freight yard begins
LOTS["paddock"] = [(a, b, max(2, int(math.dist(a, b) / 2.65)), 90, WHITE, 0.84) for a, b in _pk]
# ---- the freight yard behind T8 and T9 as the helicopter showed it on race day 2024 (race film 53-58 s, sprint film 322-327 s): air freight in tall stacks along the ramp,
# fork lifts, four sea containers, a row of white cabins, dark vans and cars
import random as _rnd

_C = {
    "white": (0.70, 0.71, 0.71),
    "silver": (0.44, 0.46, 0.48),
    "grey": (0.20, 0.21, 0.22),
    "beige": (0.60, 0.46, 0.26),
    "blue": (0.03, 0.09, 0.34),
    "lblue": (0.13, 0.33, 0.56),
    "black": (0.017, 0.017, 0.019),
    "dark": (0.05, 0.052, 0.057),
    "red": (0.50, 0.018, 0.02),
    "plum": (0.045, 0.025, 0.05),
    "green": (0.015, 0.13, 0.085),
    "wood": (0.40, 0.25, 0.12),
}
_lin = lambda T: lambda y: next(a[0] + (b[0] - a[0]) * (a[1] - y) / (a[1] - b[1]) for a, b in zip(T, T[1:]) if y >= b[1] or b is T[-1])
_west = _lin([(114.6, 174.0), (118.0, 153.0), (120.0, 137.0), (122.6, 125.0), (124.6, 110.0), (130.6, 91.4), (135.0, 78.0)])
_east = _lin([(128.6, 174.0), (132.2, 165.0), (136.0, 155.0), (140.0, 145.0), (144.6, 134.0), (149.0, 112.0), (154.6, 85.0), (156.0, 78.0)])
_zone = [
    (163.0, (("uld", "white", 3, 5), ("uld", "silver", 2, 3), ("crate", "white", 2, 2))),
    (
        151.5,
        (("crate", "white", 2, 4), ("uld", "silver", 2, 2), ("crate", "silver", 2, 2), ("crate", "red", 1, 1), ("crate", "grey", 1, 1)),
    ),
    (
        139.0,
        (("crate", "blue", 2, 5), ("crate", "beige", 2, 4), ("crate", "red", 1, 2), ("crate", "white", 1, 2), ("crate", "lblue", 1, 1)),
    ),
    (
        117.0,
        (("crate", "black", 2, 7), ("crate", "dark", 2, 4), ("crate", "white", 2, 3), ("crate", "beige", 1, 1), ("crate", "grey", 1, 2)),
    ),
    (
        99.0,
        (
            ("crate", "black", 2, 5),
            ("crate", "white", 2, 3),
            ("crate", "lblue", 2, 2),
            ("crate", "dark", 1, 3),
            ("crate", "grey", 2, 2),
            ("crate", "green", 1, 1),
            ("crate", "wood", 1, 1),
        ),
    ),
    (88.0, (("crate", "black", 3, 5), ("crate", "plum", 2, 2), ("crate", "white", 1, 3), ("crate", "dark", 2, 3), ("crate", "wood", 1, 1))),
    (0.0, (("crate", "red", 3, 7), ("crate", "black", 3, 3))),
]


def _freight():
    """rows square to the ramp, two and two with a gangway between them; a stack is one kind of case, a neighbour often the same"""
    r = _rnd.Random(24)
    o = []
    y = 172.4
    n = 0
    h0 = -72.0
    while y > 80.0:
        a, b = _west(y), _east(y) - 2.2
        x = a + r.uniform(0, 0.5)
        last = None
        while x < b:
            kinds = next(k for lim, k in _zone if y > lim)
            k, c, top, _ = (
                last
                if last and r.random() < (0.2 if last[1] == "red" and y > 95 else 0.55) and last in kinds
                else r.choices(kinds, [q[3] for q in kinds])[0]
            )
            last = (k, c, top, _)
            w = 2.12 if k == "uld" else 2.52
            if x + w > b + 1.3:
                break
            yy = y + (x - a) * 0.31  # the rows run square to the ramp, not to the compass
            if r.random() > 0.035:
                z = 0.0
                hd = h0 + r.gauss(0, 1.2) + (180 if r.random() < 0.5 else 0)
                tall = r.choices((1, 2, 3), (0.12, 0.62, 0.62 if top > 2 else 0))[0] if top > 1 else 1
                tone = r.uniform(0.86, 1.08)
                for j in range(min(tall, top)):
                    sh = r.uniform(0.92, 1.0) if k == "uld" else r.choice((0.62, 0.9, 1.0, 1.0, 1.25))
                    s_ = (
                        (1.0, sh, r.uniform(1.0, 1.9) if k == "uld" and j == 0 else 1.0)
                        if k == "uld"
                        else (r.uniform(0.94, 1.0), sh, r.uniform(0.9, 1.0))
                    )
                    o.append(
                        [
                            x + w / 2 + r.gauss(0, 0.05),
                            yy + r.gauss(0, 0.05),
                            hd + r.gauss(0, 0.8),
                            k,
                            dict(z=z, s=s_, c=tuple(min(0.85, v * tone * r.uniform(0.96, 1.04)) for v in _C[c])),
                        ]
                    )
                    z += (1.97 if k == "uld" else 1.6) * sh
            x += w + r.uniform(0.02, 0.12)
        n += 1
        y -= 3.36 if n % 4 else 4.7
    return o


LOTS["freight"] = _freight()
_ORG, _RED, _YEL, _GRN = (0.62, 0.13, 0.015), (0.42, 0.02, 0.02), (0.60, 0.36, 0.03), (0.05, 0.24, 0.10)
_BLK = (0.022, 0.022, 0.025)
_RO, _MAR, _AMB, _DGR = (0.50, 0.055, 0.015), (0.36, 0.012, 0.05), (0.62, 0.22, 0.015), (0.03, 0.10, 0.07)


def _f(x, y, h, c=_ORG):
    """a forklift; its paint a little sun-worn"""
    k = 0.72 + 0.28 * ((x * 7.3 + y * 3.1) % 1.0)
    return [x, y, h, "forklift", dict(c=tuple(round(q * k + 0.008, 4) for q in c))]


_rf = _rnd.Random(7)
LOTS["fork"] = (
    [
        _f(117.3 + 0.48 * i, 205.0 - 1.62 * i, 196.5 + _rf.gauss(0, 1.3), c)
        for i, c in enumerate((_BLK, _BLK, _RO, _MAR, _RO, _ORG, _MAR, _RED, _AMB, _BLK, _BLK))
    ]
    + [
        _f(x, y, h, c)
        for x, y, h, c in (
            (117.0, 181.8, 105.0, _RED),
            (97.0, 190.9, 13.0, _RED),
            (97.3, 189.3, 11.0, _RED),
            (97.3, 187.6, 14.0, _ORG),
            (97.6, 186.0, 12.0, _RO),
            (97.7, 184.3, 10.0, _RED),
            (96.7, 178.0, 190.0, _YEL),
            (98.1, 176.2, 16.0, _RO),
            (99.3, 173.8, 194.0, _MAR),
            (102.5, 172.2, 14.0, _RED),
            (96.1, 170.9, 15.0, _RED),
            (99.0, 164.6, 98.0, _RED),
            (105.5, 161.5, 172.0, _BLK),
            (103.9, 148.0, 100.0, _BLK),
            (103.7, 143.3, 78.0, (0.62, 0.62, 0.60)),
            (102.9, 133.9, 104.0, _BLK),
            (100.3, 127.7, 96.0, _RED),
        )
    ]
    + [
        _f(
            _west(y) - 2.3 + _rf.uniform(-0.7, 0.3),
            y + _rf.uniform(-0.5, 0.5),
            18.0 + _rf.gauss(0, 9),
            _rf.choice((_ORG, _ORG, _RED, _RED, _YEL)),
        )
        for y in (166.0, 162.6, 156.0, 152.6, 148.2, 141.0, 133.0, 126.4, 120.8, 117.6, 112.4, 109.0, 105.4, 101.8, 97.2, 93.8, 90.4, 86.4)
    ]
)
_box = lambda x, y, h, c: [x, y, h, "box40", dict(c=c)]
_rfr = lambda i, c: [
    96.0 - 0.068 * 2.56 * (i + 0.5),
    159.4 - 2.555 * (i + 0.5),
    176.0 + (0.5, -0.6, 0.2, -0.3)[i % 4],
    "reefer",
    dict(c=c, s=(1.0, 1.0, 1.0)),
]  # cold containers side by side, their machines towards the lap; eight white, four dark blue
_tr = lambda x, y, h, c: [x, y, h, "trailer", dict(c=c)]
LOTS["cases"] = [
    [102.6 + dx, 139.7 + dy, 176.0 + j, "crate", dict(c=c, z=z, s=q)]
    for dx, dy, j, c, z, q in (
        (0, 0, 0, (0.02, 0.02, 0.022), 0, (1, 0.8, 0.9)),
        (0, 0, 1, (0.72, 0.72, 0.70), 1.28, (0.98, 0.5, 0.9)),
        (0, 0, -1, (0.03, 0.035, 0.06), 2.08, (0.98, 0.75, 0.9)),
        (2.7, -0.3, 1, (0.02, 0.02, 0.022), 0, (1, 1, 0.9)),
        (2.7, -0.3, 2, (0.02, 0.02, 0.022), 1.6, (1, 0.8, 0.9)),
    )
]  # the stack behind the cold containers
LOTS["yard"] = (
    [
        _box(100.2, 210.9, 197.5, (0.12, 0.16, 0.29)),
        _box(100.95, 208.45, 198.0, (0.15, 0.21, 0.35)),
        _box(101.7, 206.0, 197.2, (0.34, 0.40, 0.33)),
        _box(102.45, 203.55, 197.5, (0.22, 0.055, 0.045)),
    ]
    + [_rfr(i, (0.76, 0.74, 0.68)) for i in range(8)]
    + [_rfr(i, (0.075, 0.08, 0.14)) for i in range(8, 12)]
    + [
        [126.0, 183.4, 108.0, "unit", dict(c=(0.06, 0.17, 0.36), s=(0.9, 0.95, 0.55))],
        [225.7, 20.6, 98.0, "unit", dict(c=(0.55, 0.62, 0.70), s=(0.95, 1.0, 1.3))],
        [222.9, 11.6, 98.0, "unit", dict(c=(0.05, 0.05, 0.055), s=(0.9, 0.95, 1.1))],
        _box(242.4, 16.4, 192.0, (0.55, 0.30, 0.08)),
        _box(231.6, 9.4, 192.0, (0.62, 0.60, 0.55)),
        _tr(221.6, 55.4, 193.0, (0.76, 0.77, 0.77)),
        _tr(234.4, 58.4, 193.0, (0.76, 0.77, 0.77)),
        _tr(146.6, 72.6, 191.0, (0.05, 0.12, 0.34)),
        _tr(176.6, 82.6, 340.0, (0.76, 0.77, 0.77)),
        [308.6, -41.6, 98.0, "unit", dict(c=(0.72, 0.73, 0.73), s=(0.9, 1.0, 1.1))],
        [312.8, -40.6, 98.0, "unit", dict(c=(0.72, 0.73, 0.73), s=(0.9, 1.0, 1.1))],
        [310.4, -48.8, 98.0, "unit", dict(c=(0.72, 0.73, 0.73), s=(0.9, 1.0, 1.0))],
    ]
    + [[180.6 + i * 3.05, 97.4 - i * 0.98, 252.0, "unit", dict(c=(0.40, 0.42, 0.43), s=(1.0, 1.0, 0.8))] for i in range(5)]
    + [[191.0, 78.4, 160.0, "truck"], [199.4, 75.4, 158.0, "truck"], [207.6, 72.0, 162.0, "van"]]
)
_dk = lambda x, y, h, k, c=(0.016, 0.016, 0.018): [x, y, h, k, dict(c=c)]
_CAR = (
    (0.016, 0.016, 0.018),
    (0.022, 0.023, 0.026),
    (0.05, 0.052, 0.058),
    (0.10, 0.105, 0.115),
    (0.13, 0.02, 0.025),
    (0.016, 0.016, 0.018),
    (0.45, 0.46, 0.47),
)


def _rank(a, b, n, h, kinds, seed, fill=0.95):
    """a straight rank of dark cars, noses one way"""
    r = _rnd.Random(seed)
    return [
        _dk(
            a[0] + (b[0] - a[0]) * i / (n - 1) + r.gauss(0, 0.1),
            a[1] + (b[1] - a[1]) * i / (n - 1) + r.gauss(0, 0.1),
            h + r.gauss(0, 1.2),
            r.choice(kinds),
            r.choice(_CAR),
        )
        for i in range(n)
        if r.random() < fill
    ]


LOTS["vans"] = (
    [_dk(105.0 + i * 0.98, 119.6 - i * 3.06, 199.0, "van") for i in range(5)]
    + _rank((110.4, 103.6), (121.6, 68.0), 13, 198.0, ("van", "sedan", "suv", "sedan"), 3)
    + _rank((97.6, 112.0), (113.6, 62.0), 18, 198.0, ("sedan", "suv", "sedan", "van"), 4)
    + _rank((91.8, 110.4), (107.8, 60.0), 18, 18.0, ("suv", "sedan", "sedan"), 5)
    + [
        [108.1, 198.5, 104.5, "suv", dict(c=(0.80, 0.79, 0.75), s=(1.02, 1.04, 1.08))],
        _dk(103.1, 197.7, 12.0, "sedan"),
        _dk(99.1, 194.6, 11.0, "sedan", (0.30, 0.32, 0.35)),
        _dk(105.0, 192.3, 12.0, "suv", (0.40, 0.45, 0.45)),
        _dk(104.0, 189.1, 13.0, "sedan"),
        _dk(103.8, 186.0, 12.0, "suv", (0.055, 0.058, 0.066)),
        _dk(99.0, 181.4, 12.0, "suv", (0.15, 0.165, 0.19)),
        _dk(104.7, 179.4, 12.0, "suv", (0.78, 0.78, 0.77)),
        [165.0, 144.2, 116.0, "van"],
        _dk(149.72, 194.4, 290.0, "sedan"),
        [98.0, 116.8, 190.0, "van"],
    ]
)
# ---- on the old runway beside the back straight: three recovery trucks, cranes, a few cars (2024 walk, s 4016-4162)
_b = lambda s, d: (391.1 + (s - 4100) * 0.5540 - 0.838 * d, 247.8 - (s - 4100) * 0.8360 - 0.550 * d)
_h = math.degrees(math.atan2(-0.8360, 0.5540))
LOTS["petrol"] = [
    [49.6, 427.6, -58.0, "sedan"],
    [56.4, 432.6, 122.0, "suv"],
    [74.55, 421.55, 120.6, "bus"],
    [68.8, 435.35, 120.2, "bus", dict(c=(0.72, 0.30, 0.07))],
    _dk(78.0, 412.5, 121.0, "van", (0.035, 0.037, 0.042)),
    [64.2, 409.0, 60.0, "suv"],
    _dk(71.6, 404.9, 32.0, "sedan", (0.42, 0.43, 0.44)),
    [72.1, 401.3, 30.0, "hatchback"],
    _dk(74.0, 389.0, 28.0, "suv", (0.30, 0.32, 0.34)),
    [77.3, 382.0, 30.0, "van"],
    _dk(91.3, 384.3, 124.0, "sedan"),
]  # the petrol station in the bend (sprint 2024 from the air)
LOTS["t12gap"] = [
    [-50.6, 543.2, 183.0, "van"],
    [-66.4, 552.9, 160.0, "van", dict(c=(0.80, 0.80, 0.78))],
    _dk(-60.4, 543.5, 184.0, "sedan"),
    [126.4, 450.4, 122.4, "truck", dict(c=(0.82, 0.82, 0.80))],
]  # the marshals' vans behind the opening at T12; a white covered lorry between the promenade and the wall before T11
LOTS["strip"] = [
    [*_b(s, d), _h + t, k]
    for s, d, t, k in (
        (4208.5, 31.0, 1.5, "rig"),
        (4195.5, 31.4, -1.0, "rig"),
        (4176.0, 30.6, 0.8, "rig"),
        (4154.0, 32.6, 3.0, "crane"),
        (4133.0, 31.2, -2.0, "crane"),
        (4104.0, 33.5, 176.0, "crane"),
        (4222.5, 33.5, 2.0, "sedan"),
        (4186.5, 26.8, 181.0, "suv"),
        (4143.0, 27.0, 4.0, "van"),
        (4118.0, 26.6, 0.0, "sedan"),
        (4111.0, 26.8, -2.0, "suv"),
        (4086.0, 30.0, 178.0, "van"),
        (4078.5, 30.4, 181.0, "truck"),
    )
]
LOTS["t14pad"] = [
    [734.95, -283.9, 125.0, "suv", dict(c=(0.62, 0.63, 0.64))],
    [728.8, -296.6, -52.0, "van", dict(c=(0.74, 0.71, 0.64))],
]  # the marshals' car at the wall and the cream van on the asphalt before T14's island (race lap 1 of 2024)
_e = lambda u, v: (445.0 + 0.5843 * u - 0.8116 * v, 92.5 - 0.8116 * u - 0.5843 * v)  # along the runway's left wall
LOTS["cases14"] = [
    [*_e(u, v), -54.2 + j, "crate", dict(c=c, s=s_)]
    for u, v, j, c, s_ in (
        (434.0, -1.05, 1.0, (0.12, 0.125, 0.13), (0.56, 0.70, 0.86)),
        (434.2, -2.5, -1.0, (0.10, 0.105, 0.11), (0.56, 0.70, 0.86)),
        (435.6, -3.9, 4.0, (0.05, 0.055, 0.06), (0.40, 0.55, 0.30)),
        (292.3, -0.75, 2.0, (0.42, 0.43, 0.44), (0.36, 0.56, 0.30)),
        (292.2, -1.7, -1.0, (0.40, 0.41, 0.42), (0.36, 0.56, 0.30)),
        (292.4, -2.65, 1.0, (0.42, 0.43, 0.44), (0.36, 0.56, 0.30)),
        (291.1, -0.75, 0.0, (0.05, 0.055, 0.06), (0.36, 0.56, 0.30)),
        (291.0, -1.75, -2.0, (0.30, 0.31, 0.32), (0.36, 0.56, 0.30)),
        (290.9, -3.5, 0.0, (0.05, 0.055, 0.06), (0.30, 0.45, 0.30)),
    )
]  # the screens' flight cases between them and the wall (race laps 1 and 12 of 2024, the replay from the air)
LOTS["cases14"] += [
    [*q[:4], dict(c=(0.50, 0.51, 0.53), s=(q[4]["s"][0] * 1.03, q[4]["s"][1] * 1.03, 0.045), z=q[4]["s"][2] * 1.54 + 0.004)]
    for q in LOTS["cases14"]
]  # their pale lids
LOTS["t1road"] = [
    [*(-317.49, -289.55), 13.6, "van"],
    [*(-335.48, -293.46), 15.0, "suv", dict(c=(0.60, 0.61, 0.62))],
]  # ambulance and pickup on the service road outside T1 (race week 2024 from the air)
LOTS["t6"] = [
    [-474.6, 317.4, 108.4, "van", dict(c=(0.76, 0.77, 0.77))],
    _dk(-478.7, 331.3, 107.0, "suv"),
    _dk(-480.2, 336.4, 107.0, "sedan"),
]  # T6's braking zone: the white ambulance and two dark cars on the service road (sprint 2024 from the air)
LOTS["t15road"] = [
    [704.2, -340.0, 125.6, "van", dict(c=(0.76, 0.77, 0.77))],
    [693.5, -323.4, 125.6, "van", dict(c=(0.76, 0.77, 0.77))],
]  # two white vans behind the wall before T15 (race 2024 from the air)
LOTS["t8"] = []  # the minibus and the silver pickup behind the wall before T8 are drawn by hand (raceweek.PLACES)
LOTS["path11"] = [
    _dk(129.9, 533.8, 121.0, "van"),
    _dk(126.4, 539.6, 122.0, "suv"),
    _dk(123.0, 545.3, 120.4, "van"),
    _dk(119.6, 550.9, 121.2, "suv"),
]  # four black cars on the service road before T11 (sprint film, lap 1)
LOTS["t10in"] = [_f(257.0, 191.8, 66.0, _RED)]  # behind T10's inner fence (race replay 2024); the small things beside it: trackside.py
_wh = lambda x, y, h, k: [x, y, h, k, dict(c=(0.74, 0.75, 0.75))]
LOTS["bank16"] = (
    [_wh(305.4 + i * 2.7, -153.2 - i * 0.1, 78.0, k) for i, k in enumerate(("suv", "van", "sedan"))]
    + [_wh(307.0 + i * 2.7, -164.0 - i * 0.1, 78.0, k) for i, k in enumerate(("van", "suv"))]
    + [_wh(326.6 + i * 0.5, -153.4 - i * 4.8, 170.0, k) for i, k in enumerate(("suv", "sedan", "van"))]
    + [
        [x, y, h, "unit", dict(c=(0.36, 0.42, 0.47))]
        for x, y, h in ((335.5, -154.6, 105.0), (338.0, -161.4, 118.0), (341.9, -167.4, 130.0))
    ]
    + [
        _box(334.6, -172.2, 14.0, (0.70, 0.71, 0.71)),
        [334.6, -172.2, 14.0, "box40", dict(c=(0.05, 0.16, 0.38), z=2.60)],
        _box(316.0, -172.6, 11.0, (0.27, 0.13, 0.06)),
    ]
)  # the yard behind the bank between T16 and the main stand: cars, cabins along the round wall, containers (satellite)
LOTS["t12in"] = []  # the pickup on the lane inside T12 is drawn by hand (raceweek.PLACES)
LOTS["t7"] = [
    ((-262.8, 313.0), (-237.2, 256.8), 23, 90, None, 0.55),
    ((-224.8, 265.6), (-245.8, 319.0), 21, 90, None, 0.45),
    ((-220.0, 222.2), (-211.8, 204.8), 8, 66, None, 0.4),
    ((-202.4, 211.0), (-209.0, 229.8), 8, 90, None, 0.3),
]  # behind the bank from T6 to T7 (satellite; sprint 2024 from the air)
# ---- (satellite) the driving school's white cars between their hurdles and along the lot's edge, the long row beside the car park's hedge; the white trailers in the truck yard south-east of the main stand
_W = dict(c=(0.78, 0.78, 0.76))
_sc = (
    (370.6, 676.4, 62),
    (376.4, 664.0, 22),
    (371.6, 657.6, 150),
    (387.4, 669.0, 150),
    (388.6, 658.0, 150),
    (387.2, 648.0, 30),
    (380.0, 642.4, 150),
    (389.4, 643.0, 150),
    (402.6, 632.0, 65),
    (391.4, 624.6, 150),
    (404.6, 618.4, 145),
    (409.2, 609.0, 30),
    (387.8, 617.4, 165),
    (393.4, 613.4, 140),
    (419.0, 611.0, 150),
    (413.6, 604.4, 145),
    (416.8, 598.4, 150),
    (420.0, 592.0, 145),
    (398.0, 596.6, 30),
    (394.4, 588.0, 130),
    (432.0, 589.0, 170),
    (421.0, 581.6, 150),
    (430.6, 579.6, 40),
    (445.6, 569.6, 150),
    (457.4, 571.6, 165),
    (376.4, 578.0, 120),
    (370.0, 598.0, 115),
    (361.0, 635.6, 110),
    (358.4, 646.4, 100),
    (353.6, 674.6, 105),
)
LOTS["school"] = [[x, y, float(a), ("hatchback", "sedan", "sedan", "hatchback")[i % 4], _W] for i, (x, y, a) in enumerate(_sc)]
LOTS["schoolrow"] = [
    ((433.2, 446.4), (437.0, 448.8), 2, 90, WHITE, 1.0),
    ((438.6, 449.8), (449.6, 456.8), 5, 90, DARK, 1.0),
    ((451.4, 457.9), (486.6, 480.1), 16, 90, WHITE, 0.95),
]
_ty = (
    [(318.6 + 5.2 * i, -268.6 + 1.2 * i) for i in (0, 1, 2.6, 3.6, 4.6)]
    + [(346.6 + 5.2 * i, -285.4 + 1.2 * i) for i in range(8)]
    + [(323.0, -284.0), (328.2, -282.8), (335.2, -284.4)]
)
LOTS["truckyard"] = [[x + k * 1.28 * 0.975, y + k * 1.28 * 0.222, 102.8, "trailer", _W] for x, y in _ty for k in (-1, 1)] + [
    [396.6, -253.6, -42.0, "trailer", _W],
    [300.6, -291.6, -12.0, "van", _W],
    [299.4, -285.6, 80.0, "truck", dict(c=(0.62, 0.13, 0.05))],
    [387.0, -283.0, 30.0, "van", _W],
]
# (satellite) the cabins at the kart circuit's yard: three rows side by side, one of them red; white units before the dark shed inside T7
_kc = lambda x, y, n, h=(0.76, 0.77, 0.76): [
    [x + 2.95 * (i - (n - 1) / 2) * 0.866, y + 2.95 * (i - (n - 1) / 2) * 0.5, -60.0, "unit", dict(c=h)] for i in range(n)
]
LOTS["kart"] = _kc(-137.1, 338.4, 3) + _kc(-122.9, 339.7, 6)
LOTS["kart"][6][4] = dict(c=(0.55, 0.05, 0.05))
LOTS["yard7"] = [[-185.4, 269.6, 30.6, "unit", _W], [-179.9, 272.9, 30.6, "unit", _W]]
