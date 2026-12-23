"""
The engine bay's small stuff on one picture, laid out like the cabin's (trim_sheet.py): strips that repeat along a part (heat blankets, gold foil,
silicone and braided hoses, the radiator's fins, heated titanium), flat colours and metals, the faces of bolts, caps and labels, and one large
face: the engine's cam cover, which is cast and painted in one piece.

Strips run right across the picture, so they repeat along their length; across they are used from edge to edge.
"""
import math

import numpy as np

import lettering as A
import trim_sheet as D
from prints import Sheet, ink
from wheel_print import halve, picture

SHEET = "bay_details"
SIZE, HIGH = 1024, 1344                         # columns and rows
# name: (texels across, millimetres a texel)
STRIPS = {"foil": (160, 0.8), "gold": (96, 0.8), "silicone": (48, 0.8), "steel": (32, 0.4), "sleeve": (48, 0.6), "duct": (32, 0.5), "heat": (64, 1.0), "fins": (64, 0.5), "wrap": (48, 0.5), "crackle": (96, 0.4)}
TEAL = (0.004, 0.115, 0.130)
# name: colour, roughness, metal
PLAIN = {"black": ((0.013, 0.013, 0.014), 0.50, 0), "white": ((0.62, 0.62, 0.60), 0.45, 0), "tank": ((0.50, 0.49, 0.42), 0.38, 0), "coolant": ((0.040, 0.30, 0.27), 0.36, 0), "alloy": ((0.52, 0.52, 0.53), 0.46, 1),
         "cast": ((0.30, 0.30, 0.305), 0.62, 0.85), "steel": ((0.34, 0.34, 0.35), 0.40, 1), "dark": ((0.050, 0.051, 0.055), 0.42, 1), "blue": ((0.010, 0.085, 0.42), 0.34, 0.80), "red": ((0.42, 0.010, 0.010), 0.34, 0.80),
         "gold": ((0.55, 0.34, 0.09), 0.50, 1), "teal": (TEAL, 0.42, 0), "plank": ((0.150, 0.088, 0.042), 0.72, 0), "rubber": ((0.010, 0.010, 0.010), 0.88, 0), "tube": ((0.30, 0.305, 0.315), 0.42, 0), "yellow": ((0.60, 0.33, 0.012), 0.45, 0)}
CELLS = ["socket", "turn", "pins", "cap", "coil", "clamp", "hot", "water", "oil", "badge_l", "badge_r", "vent", "mesh", "catch", "fuel", "pulley"]
CELL, PATCH = 128, 64
_foot, _y = {}, 0
for _name, (_h, _mm) in STRIPS.items():
    _foot[_name] = _y
    _y += _h
PLAIN_Y = _y
CELLS_Y = PLAIN_Y + PATCH
COVER_Y, COVER, COVER_MM = CELLS_Y + 2 * CELL, (960, 336), 0.40          # the cam cover: where it starts, its texels, and millimetres each


def strip(name, along, across):
    """Texture coordinates `along` metres down a strip, `across` it from 0 to 1"""
    h, mm = STRIPS[name]
    a, b = np.broadcast_arrays(np.asarray(along, float), np.asarray(across, float))
    return np.stack([a * 1e3 / mm / SIZE, (_foot[name] + 1.5 + b * (h - 3)) / HIGH], -1)


def plain(name):
    return np.array([(list(PLAIN).index(name) + 0.5) * PATCH, PLAIN_Y + PATCH / 2]) / (SIZE, HIGH)


def cell(name, x, y):
    """Texture coordinates in a cell: x to the right and y up, -1 to 1 from edge to edge"""
    k = CELLS.index(name)
    r = CELL / 2 - 2
    return np.stack([(k % 8 + 0.5) * CELL + np.asarray(x, float) * r, CELLS_Y + (k // 8 + 0.5) * CELL + np.asarray(y, float) * r], -1) / (SIZE, HIGH)


def cover(x, y):
    """Texture coordinates on the cam cover, metres from its middle: x along the engine, y across"""
    return np.stack([COVER[0] / 2 + 1e3 * np.asarray(x, float) / COVER_MM, COVER_Y + COVER[1] / 2 + 1e3 * np.asarray(y, float) / COVER_MM], -1) / (SIZE, HIGH)


# ---------------------------------------------------------------------------------------------------------------------
# The strips: colour, roughness, metal and height in millimetres over (u, v) in texels
# ---------------------------------------------------------------------------------------------------------------------
def creased(rng, shape, n):
    """Foil that has been pressed on by hand: flat facets between fine creases"""
    u, v = np.meshgrid(np.arange(shape[1]) + 0.0, np.arange(shape[0]) + 0.0)
    far = np.full((2, *shape), 1e9)
    lean = np.zeros(shape)
    for x, y, a in zip(rng.uniform(0, shape[1], n), rng.uniform(0, shape[0], n), rng.uniform(-1, 1, n)):
        dx, dy = (u - x + shape[1] / 2) % shape[1] - shape[1] / 2, (v - y + shape[0] / 2) % shape[0] - shape[0] / 2
        d = np.hypot(dx * 0.6, dy)
        first = d < far[0]
        far[1] = np.where(first, far[0], np.minimum(far[1], d))
        lean = np.where(first, a, lean)
        far[0] = np.where(first, d, far[0])
    return np.clip(1 - (far[1] - far[0]) / 3.0, 0, 1), lean, far[0]


def strips():
    rng = np.random.default_rng(12)
    col, rough, metal, high = np.zeros((PLAIN_Y, SIZE, 3)), np.zeros((PLAIN_Y, SIZE)), np.zeros((PLAIN_Y, SIZE)), np.zeros((PLAIN_Y, SIZE))
    for name, (h, mm) in STRIPS.items():
        u, v = np.meshgrid(np.arange(SIZE) + 0.0, np.arange(h) + 0.0)
        soft = D.cloud(rng, (h, SIZE), 40, 14)
        if name in ("foil", "gold"):                        # both matt enough that the sun doesn't burn out on them
            tone = (0.66, 0.66, 0.67) if name == "foil" else (0.60, 0.37, 0.11)
            fold = 1 - np.clip(np.abs(D.cloud(rng, (h, SIZE), 26, 12)) * 2.6, 0, 1)             # soft folds from being pressed on by hand
            z = 0.55 * fold + 0.10 * D.cloud(rng, (h, SIZE), 7, 5)
            if name == "foil":                              # a quilted blanket: a small dimple every 8 mm, a taped seam along its edge
                a, b = (u + 5 * (np.floor(v / 10) % 2)) % 10 - 5, v % 10 - 5
                z = z * 0.45 + 0.42 * np.clip(1 - np.hypot(a, b) / 4.5, 0, 1)
                z = np.where(v > h - 24, 0.3 * z + 0.5, z)
            c, r, m = (0.95 + 0.04 * fold + 0.03 * soft)[..., None] * np.array(tone), 0.46 + 0.05 * soft if name == "foil" else 0.54 + 0.06 * soft, 0.72 if name == "foil" else 0.80
            if name == "foil":
                c = c * np.where((v > h - 27) & (v < h - 24), 0.62, 1.0)[..., None]
        elif name == "silicone":
            ply = np.abs((v / 5 + u / 9) % 1 - 0.5) * 2
            c, r, m, z = (0.94 + 0.05 * ply + 0.03 * soft)[..., None] * np.array((0.012, 0.050, 0.36)), 0.34, 0, 0.08 * ply
        elif name == "steel":
            c, r, m, z = D.braid(u, v, 4, (0.46, 0.46, 0.47), 0.40, 1, 0.20)
        elif name == "sleeve":
            c, r, m, z = D.braid(u, v, 8, (0.026, 0.026, 0.028), 0.72, 0, 0.35)
        elif name == "wrap":                                # a hose in fire sleeve
            c, r, m, z = D.braid(u, v, 6, (0.36, 0.080, 0.022), 0.70, 0, 0.30)
        elif name == "duct":
            wave = 0.5 + 0.5 * np.cos(2 * math.pi * u / 16)
            c, r, m, z = (0.012 + 0.020 * wave)[..., None] * np.ones(3), 0.72, 0, 1.6 * wave ** 0.7
        elif name == "heat":
            keys, tones = [0.0, 0.14, 0.30, 0.46, 0.62, 0.80, 1.0], np.array([(0.33, 0.28, 0.23), (0.46, 0.32, 0.17), (0.50, 0.26, 0.17), (0.36, 0.22, 0.42), (0.18, 0.29, 0.56), (0.30, 0.31, 0.33), (0.38, 0.35, 0.32)])
            t = np.clip(v / h + 0.05 * soft, 0, 1)
            c, r, m, z = np.stack([np.interp(t, keys, tones[:, i]) for i in range(3)], -1), 0.33, 1, 0
        elif name == "fins":                                # flat tubes across, folded fins between them
            tube = v % 16 < 4
            fold = np.abs((u % 4) / 2 - 1)
            tone = np.where(tube, 0.30, 0.035 + 0.16 * fold ** 2)
            c, r, m, z = tone[..., None] * np.ones(3), np.where(tube, 0.42, 0.55), 1, np.where(tube, 1.2, 0.8 * fold)
        else:                                               # crackle paint
            crease, lean, far = creased(rng, (h, SIZE), 5000)
            c, r, m, z = (1.0 + 0.05 * lean - 0.24 * crease)[..., None] * np.array(TEAL), 0.42 + 0.20 * crease, 0, 0.16 * (1 - crease)
        k = slice(_foot[name], _foot[name] + h)
        col[k], rough[k], metal[k], high[k] = c, r, m, z
    return np.clip(col, 0.003, 0.95), rough, metal, high


# ---------------------------------------------------------------------------------------------------------------------
# The faces
# ---------------------------------------------------------------------------------------------------------------------
def faces(s):
    alloy, dark, black, white = (np.array(PLAIN[k][0]) for k in ("alloy", "dark", "black", "white"))
    r, metal, print_ = CELL / 2 - 2, dict(rough=0.36, metal=1.0), dict(rough=0.42, metal=0.0)
    for k, name in enumerate(CELLS):
        c = np.array([(k % 8 + 0.5) * CELL, CELLS_Y + (k // 8 + 0.5) * CELL])

        def disc(q, colour, at=(0, 0), **kw):
            s.ring(c + np.array(at), 0, q, colour, **kw)
        if name == "socket":
            s.box(c, (CELL, CELL), alloy * 0.85, **metal)
            disc(0.70 * r, alloy * 1.1, high=0.6, **metal)
            s.area([c + 0.40 * r * np.array([math.cos(a), math.sin(a)]) for a in np.arange(6) * math.pi / 3], black * 0.4, rough=0.8, metal=0, high=-4)
        elif name == "turn":
            s.box(c, (CELL, CELL), alloy * 0.8, **metal)
            s.ring(c, 0.74 * r, 0.82 * r, alloy * 0.15, rough=0.7, high=-3)
            s.line([c - [0.5 * r, 0], c + [0.5 * r, 0]], 0.22 * r, alloy * 0.08, rough=0.7, high=-4)
        elif name == "pins":
            s.box(c, (CELL, CELL), dark, **metal)
            disc(0.80 * r, black, high=-2, **print_)
            for q, n in ((0.55, 12), (0.24, 5)):
                for a in np.arange(n) * 2 * math.pi / n:
                    disc(4.0, PLAIN["gold"][0], (q * r * math.cos(a), q * r * math.sin(a)), high=1.0, **metal)
        elif name == "cap":                                 # a pressure cap: a ring of grips and a warning triangle
            s.box(c, (CELL, CELL), black * 1.6, **print_)
            disc(0.96 * r, black * 1.6, high=0, **print_)
            for a in np.arange(12) * math.pi / 6:
                s.line([c + 0.72 * r * np.array([math.cos(a), math.sin(a)]), c + 0.96 * r * np.array([math.cos(a), math.sin(a)])], 7, black * 2.4, high=2.5, **print_)
            tri = [c + 0.52 * r * np.array(p) for p in ((-0.95, -0.62), (0.95, -0.62), (0.0, 1.0))]
            s.area(tri, PLAIN["yellow"][0], **print_)
            s.line([c + [0, 0.24 * r], c + [0, -0.06 * r]], 5, black, **print_)
            disc(3.5, black, (0, -0.20 * r), **print_)
        elif name == "coil":                                # a coil's top: its plug on one side, one screw
            s.box(c, (CELL, CELL), black * 1.3, r=10, high=0, **print_)
            s.frame(c, (0.92 * CELL, 0.92 * CELL), 4, black * 2.6, r=10, high=1.5, **print_)
            s.box(c + [0, 0.42 * r], (0.9 * r, 0.62 * r), black * 0.7, r=4, high=3, **print_)
            s.box(c + [0, 0.66 * r], (0.5 * r, 0.12 * r), PLAIN["red"][0], rough=0.45, metal=0, high=4)
            disc(0.24 * r, alloy, (0, -0.50 * r), high=2.0, **metal)
            disc(0.11 * r, black * 0.4, (0, -0.50 * r), high=-1, **print_)
        elif name == "clamp":
            s.box(c, (CELL, CELL), alloy * 0.9, **metal)
            for x in np.arange(-5, 6) * 11:
                s.line([c + [x, -0.7 * r], c + [x + 4, 0.7 * r]], 4, alloy * 0.10, rough=0.7, high=-2)
        elif name in ("hot", "water", "oil", "fuel"):
            words, colour = {"hot": (("HOT", "PRESSURE"), PLAIN["yellow"][0]), "water": (("WATER", "1.1 BAR"), white), "oil": (("OIL", "WARM 80"), white), "fuel": (("FUEL", "6.0 BAR"), PLAIN["red"][0])}[name]
            s.box(c, (CELL, CELL), colour, **print_)
            over = white if name == "fuel" else black
            for i, w in enumerate(words):
                s.text(w, {3: 0.50, 4: 0.44}.get(len(w), 0.35 if len(w) == 5 and i == 0 else 0.23) * r, c + [0, (0.34 - 0.80 * i) * r], over, stroke=0.20, **print_)
            s.line([c + [-0.86 * r, -0.10 * r], c + [0.86 * r, -0.10 * r]], 3, over, **print_)
        elif name.startswith("badge"):                      # two cells side by side: the plate on the airbox
            s.box(c, (CELL, CELL), black * 0.8, **print_)
            left = name.endswith("l")
            s.line([c + [-1.2 * r, -0.62 * r], c + [1.2 * r, -0.62 * r]], 4, np.array(TEAL) * 2.4, **print_)
            s.text("LC-GT" if left else "V8", 0.36 * r, c + [0.86 * r if left else -0.82 * r, 0.08 * r], white, stroke=0.17, side=-1 if left else 1, **print_)
            for x in () if left else (0.16, 0.36, 0.56):        # the slanted ribs of its cam covers
                s.line([c + [x * r, -0.10 * r], c + [(x + 0.16) * r, 0.44 * r]], 7, np.array(TEAL) * 2.4, **print_)
        elif name == "vent":
            s.box(c, (CELL, CELL), black, rough=0.6, metal=0, high=0)
            for y in np.arange(-4, 5) * 13:
                s.line([c + [-0.8 * r, y], c + [0.8 * r, y]], 6, black * 0.3, rough=0.9, high=-4)
        elif name == "mesh":
            s.box(c, (CELL, CELL), black * 0.3, rough=0.9, metal=0, high=-3)
            for q in np.arange(-13, 14) * 9.0:
                for lean in (1, -1):
                    a, b = max(-r, q - r), min(r, q + r)
                    s.line([c + [a, lean * (a - q)], c + [b, lean * (b - q)]], 2.2, alloy * 0.55, high=0, **metal)
        elif name == "catch":                               # a sprung catch, seen from above
            s.box(c, (CELL, CELL), alloy * 0.55, high=-1, **metal)
            s.box(c, (1.5 * r, 0.9 * r), alloy, r=8, high=1.5, **metal)
            s.box(c + [0.10 * r, 0], (0.95 * r, 0.42 * r), alloy * 0.25, r=5, high=-1.5, **metal)
            s.line([c + [-0.62 * r, -0.30 * r], c + [-0.62 * r, 0.30 * r]], 8, alloy * 1.2, high=3, **metal)
        else:                                               # a pulley's face
            s.box(c, (CELL, CELL), dark, **metal)
            disc(0.94 * r, alloy * 0.6, high=0, **metal)
            disc(0.74 * r, black, high=-3, **print_)
            disc(0.40 * r, alloy, high=1, **metal)
            for a in np.arange(6) * math.pi / 3:
                disc(5, dark, (0.28 * r * math.cos(a), 0.28 * r * math.sin(a)), high=3, **metal)


def cam_cover(s):
    """The engine's cam cover: crackle paint over a casting, a flange with bolts all round, a deep channel along the middle for the four coils, and
    beside it slanted ribs whose tops have been milled bright"""
    w, h = COVER
    mid = np.array([w / 2, COVER_Y + h / 2])
    t0 = _foot["crackle"]
    k = (slice(COVER_Y, COVER_Y + h), slice(0, w))
    reps = np.arange(h) % STRIPS["crackle"][0]
    s.col[k], s.rough[k], s.metal[k], s.high[k] = s.col[t0 + reps][:, :w], s.rough[t0 + reps][:, :w], 0, 0.5 * s.high[t0 + reps][:, :w]
    alloy, black, teal = np.array(PLAIN["alloy"][0]), np.array(PLAIN["black"][0]), np.array(TEAL)
    crackle = dict(rough=0.48, metal=0)
    # the step from the flange up to the cover, with its shade at the foot
    s.frame(mid, (w - 44, h - 44), 7, teal * 0.30, r=30, high=-1.0, **crackle)
    s.frame(mid, (w - 58, h - 58), 6, teal * 1.25, r=26, high=1.5, **crackle)
    # the coils' channel
    s.box(mid, (w - 100, 116), teal * 0.34, r=18, high=-3.0, **crackle)
    s.frame(mid, (w - 100, 116), 5, teal * 0.16, r=18, high=-1.5, **crackle)
    for side in (1, -1):
        for i, x in enumerate(np.linspace(-0.40, 0.40, 13) * w):
            a, b = mid + [x - 9 * side, side * 72], mid + [x + 21 * side, side * (h / 2 - 38)]
            s.line([a + [3, -2], b + [3, -2]], 11, teal * 0.40, high=0.5, **crackle)
            s.line([a, b], 9, teal * 1.1, high=2.6, **crackle)
            s.line([a, b], 4.5, alloy, high=3.2, rough=0.30, metal=1.0)
    for x in np.linspace(-1, 1, 6) * (w / 2 - 14):
        for side in (1, -1):
            c = mid + [x, side * (h / 2 - 11)]
            s.ring(c, 0, 10, teal * 0.35, high=0.4, **crackle)
            s.ring(c, 0, 7.6, alloy, high=2.2, rough=0.34, metal=1.0)
            s.ring(c, 0, 3.4, black * 0.4, high=-1.5, rough=0.8, metal=0)


def pictures():
    """Colour, normals, and roughness with metal"""
    s = Sheet((SIZE, HIGH), 1.0)
    s.col[:PLAIN_Y], s.rough[:PLAIN_Y], s.metal[:PLAIN_Y], s.high[:PLAIN_Y] = strips()
    for i, (c, r, m) in enumerate(PLAIN.values()):
        s.box(((i + 0.5) * PATCH, PLAIN_Y + PATCH / 2), (PATCH, PATCH), ink(c), rough=r, metal=float(m))
    faces(s)
    cam_cover(s)
    rough, metal = halve(s.rough), halve(s.metal)
    return (picture("lc_bay_colour", s.col, True), picture("lc_bay_normal", A.heights_to_normals(halve(s.high) * 0.55, (2.0, 2.0)), False),
            picture("lc_bay_rough", np.stack([np.ones_like(rough), rough, metal], -1), False))
