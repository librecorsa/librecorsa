"""
Everything printed in the cabin but on the steering wheel, on one picture: the switch panel's face, and the labels on the
car's plate, its computers, power box and radio, the fire bottle, fuel cell, seat and belts. Five texels to the millimetre.

The switch panel is laid out here (PANEL), so that the print and the switches (cabin_switches.py) can't disagree. The makers
named on the labels, Keldrix, Sorvane and Ostrivane, are invented.
"""
import math

import numpy as np

import lettering as A
from prints import Sheet
from skin import Part

SIZE, TEXEL = (2048, 1536), 0.2                       # the sheet, and millimetres a texel
FACE = (176.0, 276.0)                                 # the switch panel, millimetres
COLUMNS = (60.0, 20.0, -20.0, -60.0)                  # x of the panel's four columns, to the driver's left of its middle
# group: colour, the foot and top of its frame, how high its controls and its legends stand, what they are: (legend, kind,
# colour, whether it's on), from the driver's left
PANEL = {
    "POWER": ("red", 85, 130.5, 107.5, 89.5, (("FIRE", "covered", "red", False), ("MASTER", "toggle", None, True), ("IGN", "toggle", None, True), ("START", "start", "green", False))),
    "ENGINE": ("yellow", 38, 82, 61, 42.5, (("PUMP 1", "toggle", None, True), ("PUMP 2", "toggle", None, False), ("FAN", "toggle", None, True), ("ALT", "toggle", None, True))),
    "LIGHTS": ("white", -3, 34, 18, 3, (("HEAD", "key", "white", True), ("RAIN", "key", "red", False), ("HAZARD", "key", "orange", False), ("CABIN", "key", "white", True))),
    "AIR": ("blue", -47, -10, -26, -41, (("BLOWER", "key", "blue", True), ("HELMET", "key", "blue", True), ("DEMIST", "key", "blue", False), ("DRINK", "key", "green", False))),
}
KNOBS = {"WIPER": (54.0, ("0", "1", "2", "3"), 0), "DASH": (0.0, ("1", "2", "3", "4", "5"), 3), "VOLUME": (-54.0, ("0", "2", "4", "6", "8"), 2)}      # x, scale, the position it's in
KNOB_Z, KNOB_NAME_Z, KNOB_SWEEP = -80.0, -106.0, 240.0
# label: the lower left corner and size on the sheet, millimetres. The panel's own place comes first
PLACES = {"panel": (2, 2, *FACE), "plate": (184, 260, 104, 40), "ecu": (184, 208, 84, 48), "logger": (184, 156, 84, 48), "power": (184, 108, 100, 44), "radio": (184, 60, 116, 44),
          "bottle": (184, 2, 160, 54), "exit": (292, 260, 40, 40), "cutoff": (336, 260, 40, 40), "belt": (272, 196, 44, 60), "seat": (320, 226, 60, 30), "fuel": (288, 108, 110, 64),
          "open": (320, 208, 60, 14), "drink": (320, 176, 60, 28), "air": (272, 176, 44, 16), "fuses": (304, 60, 96, 44), "lamp": (348, 28, 56, 24), "eng": (348, 14, 26, 9),
          "rear": (376, 14, 26, 9), "dash": (348, 3, 26, 9), "radio_tag": (376, 3, 26, 9)}
NIGHT = 0.30                                          # how brightly the panel's legends glow


def knob_angle(name, k):
    """Which way position k of a panel knob lies from straight up, radians clockwise as the driver sees it"""
    n = len(KNOBS[name][1])
    return math.radians(KNOB_SWEEP * (k / (n - 1) - 0.5))


def on_panel(x, z):
    """Texture coordinates of points on the switch panel, metres left of its middle and above it"""
    x0, y0, w, h = PLACES["panel"]
    return np.stack([(x0 + w / 2 - np.asarray(x) * 1e3) / (SIZE[0] * TEXEL), (y0 + h / 2 + np.asarray(z) * 1e3) / (SIZE[1] * TEXEL)], -1)


def corners(name, a=(0.0, 0.0), b=(1.0, 1.0)):
    """Texture coordinates of the part of a label from share a to share b of its width and height"""
    x0, y0, w, h = PLACES[name]
    x, y = np.array([a[0], b[0], b[0], a[0]]), np.array([a[1], a[1], b[1], b[1]])
    return np.stack([(x0 + x * w) / (SIZE[0] * TEXEL), (y0 + y * h) / (SIZE[1] * TEXEL)], -1)


def label(part, name, M, at, wide=None, off=0.0003, a=(0.0, 0.0), b=(1.0, 1.0), turned=False):
    """A label, or the part of it from share a to share b, stuck on a face: `at` its middle, M the face's frame (x to the
    reader's left, y out of it, z up). `turned`: its left and right exchanged, for an arrow that points the other way"""
    _x, _y, w, h = PLACES[name]
    w, h = w * (b[0] - a[0]), h * (b[1] - a[1])
    w, h = (wide or w * 1e-3), (wide or w * 1e-3) * h / w
    V = np.array([(w / 2, off, -h / 2), (-w / 2, off, -h / 2), (-w / 2, off, h / 2), (w / 2, off, h / 2)])
    q = Part("label").add(V, np.tile([0, 1.0, 0], (4, 1)), [[0, 1, 2], [0, 2, 3]], "interior_print", uv=corners(name, (b[0], a[1]), (a[0], b[1])) if turned else corners(name, a, b))
    return part.merge(q.moved(M, at))


def opens(part, M, at, wide, left):
    """The word OPEN with an arrow after it that points to the reader's right, or before it and to the left"""
    share, side = 0.556, -1 if left else 1               # the word takes this much of the label
    label(part, "open", M, at + M[:, 0] * side * wide * (1 - share) / 2, wide * share, b=(share, 1.0))
    label(part, "open", M, at - M[:, 0] * side * wide * share / 2, wide * (1 - share), a=(share, 0.0), turned=left)


def wrapped(part, name, axis_at, r, span, a0, a1, M, segs=14):
    """A label round a cylinder that lies along the frame's x: from angle a0 to a1 (degrees, 0 out along y, 90 up)"""
    t = np.linspace(0, 1, segs + 1)
    a = np.radians(a0 + (a1 - a0) * t)
    n = np.stack([0 * a, np.cos(a), np.sin(a)], 1)
    V = np.concatenate([n * r + [s * span / 2, 0, 0] for s in (1, -1)])
    x0, y0, w, h = PLACES[name]
    uv = np.concatenate([np.stack([np.full(segs + 1, (x0 + k * w) / (SIZE[0] * TEXEL)), (y0 + t * h) / (SIZE[1] * TEXEL)], 1) for k in (0, 1)])
    i, m = np.arange(segs), segs + 1
    T = np.concatenate([np.stack([i, i + m, i + m + 1], 1), np.stack([i, i + m + 1, i + 1], 1)])
    return part.merge(Part("label").add(V, np.concatenate([n, n]), T, "interior_print", uv=uv).moved(M, axis_at))


# ---------------------------------------------------------------------------------------------------------------------
# The picture
# ---------------------------------------------------------------------------------------------------------------------
WHITE, SOFT, PAPER, INK = (0.66, 0.66, 0.64), (0.30, 0.30, 0.30), (0.60, 0.60, 0.57), (0.010, 0.010, 0.011)


def barcode(s, at, size, seed):
    rng = np.random.default_rng(seed)
    x = at[0]
    while x < at[0] + size[0]:
        w = rng.choice([0.4, 0.8, 1.2])
        s.box((x + w / 2, at[1] + size[1] / 2), (w, size[1]), INK)
        x += w + rng.choice([0.4, 0.8])


def panel(s):
    x0, y0, w, h = PLACES["panel"]
    at = lambda x, z: (x0 + w / 2 - x, y0 + h / 2 + z)
    rng = np.random.default_rng(6)
    k, _x, _y = s.window(x0 - 2, y0 - 2, x0 + w + 2, y0 + h + 2)
    grain = rng.random(s.high[k].shape)
    s.col[k] = (0.0115 + 0.0045 * grain)[..., None]
    s.rough[k], s.high[k] = 0.50, 0.010 * grain
    for name, (colour, z0, z1, _z, zl, items) in PANEL.items():
        # the group's name stands in the left end of its frame, over the rods and levers of its switches
        s.frame(at(0, (z0 + z1) / 2), (FACE[0] - 14, z1 - z0), 0.9, colour, r=5, gap=(at(76, 0)[0], at(72.5 - A.strokes(name, 3.6, stroke=0.17, gap=0.27)[1], 0)[0]))
        s.text(name, 3.6, at(74.2, z1 - 0.45), WHITE, side=1, glow=NIGHT * 0.6)
        for x, (legend, kind, _c, on) in zip(COLUMNS, items):
            s.text(legend, 4.5, at(x, zl), WHITE, stroke=0.17, glow=NIGHT)
            if kind == "key":                       # the small light over each key
                s.box(at(x, PANEL[name][3] + 9.8), (9.0, 1.8), "green" if on else (0.02, 0.03, 0.02), r=0.8, glow=1.6 if on else None)
            if kind == "toggle":
                s.text("ON", 2.2, at(x + 14.0, _z + 6), SOFT)
                s.text("OFF", 2.2, at(x + 14.0, _z - 6), SOFT)
            if kind == "covered":
                s.frame(at(x, _z), (27, 31), 1.2, "red", r=3)
            if kind == "start":
                s.ring(at(x, _z), 13.2, 14.4, "green")
    for name, (x, scale, _now) in KNOBS.items():
        s.ring(at(x, KNOB_Z), 14.2, 15.0, WHITE, knob_angle(name, 0), knob_angle(name, len(scale) - 1), glow=NIGHT * 0.5)
        for i, t in enumerate(scale):
            a = knob_angle(name, i)
            e = np.array([math.sin(a), math.cos(a)])
            c = np.array(at(x, KNOB_Z))
            s.line([c + e * 15.0, c + e * 17.0], 0.7, WHITE)
            s.text(t, 3.2, c + e * 20.6, WHITE, glow=NIGHT)
        s.text(name, 4.5, at(x, KNOB_NAME_Z), WHITE, glow=NIGHT)
    s.line([at(74, -115), at(-74, -115)], 0.5, SOFT)
    s.text("LC-GT3", 7.0, at(0, -124.5), WHITE, stroke=0.2)
    s.text("KELDRIX PM-24", 2.6, at(74, -124.5), SOFT, side=1)
    s.text("28 V MAX", 2.6, at(-74, -124.5), SOFT, side=-1)


def makers_plate(s, name, maker, title, lines, seed, colour="teal"):
    """A printed foil: the maker over a coloured bar, what it is, and small print beside a barcode"""
    x0, y0, w, h = PLACES[name]
    s.box((x0 + w / 2, y0 + h / 2), (w, h), PAPER, rough=0.42)
    s.box((x0 + w / 2, y0 + h - 6.5), (w, 13), (0.004, 0.15, 0.17) if colour == "teal" else colour, rough=0.42)
    s.text(maker, 6.4, (x0 + 4, y0 + h - 6.5), WHITE, stroke=0.2, side=1)
    s.text(title, 4.8, (x0 + 4, y0 + h - 19.5), INK, stroke=0.18, side=1)
    for i, t in enumerate(lines):
        s.text(t, 2.5, (x0 + 4, y0 + h - 26.5 - 4.2 * i), INK, stroke=0.15, side=1)
    barcode(s, (x0 + w - 30, y0 + 4), (26, 9), seed)


def labels(s):
    place = lambda name: (np.array(PLACES[name][:2], float), np.array(PLACES[name][2:], float))
    # the car's own plate: engraved aluminium
    p, z = place("plate")
    s.box(p + z / 2, z + 2, (0.50, 0.50, 0.51), rough=0.36, metal=1.0)
    s.frame(p + z / 2, z - 3, 0.6, INK, r=3, rough=0.6, metal=0, high=-0.10)
    s.text("LC-GT3", 13.0, p + [z[0] / 2, 25.5], INK, stroke=0.20, rough=0.6, metal=0, high=-0.12)
    s.text("LIBRECORSA", 4.0, p + [6, 12], INK, side=1, rough=0.6, metal=0, high=-0.10)
    s.text("CHASSIS 003", 4.0, p + [z[0] - 6, 12], INK, side=-1, rough=0.6, metal=0, high=-0.10)
    s.text("BUILT IN 2026", 2.4, p + [z[0] / 2, 5.6], INK, stroke=0.15, rough=0.6, metal=0, high=-0.08)
    makers_plate(s, "ecu", "KELDRIX", "ENGINE CONTROL", ("TYPE EC-12", "SER 0417-22", "9-16 V  4 CAN"), 1)
    makers_plate(s, "logger", "KELDRIX", "DATA RECORDER", ("TYPE DR-4", "SER 0388-07", "8 GB  2 CAN"), 2)
    makers_plate(s, "power", "KELDRIX", "POWER BOX", ("TYPE PB-32", "SER 1120-15"), 3)
    p, z = place("radio")
    s.box(p + z / 2, z, (0.014, 0.014, 0.015), rough=0.5)
    s.box(p + [58, 26], (60, 24), (0.10, 0.045, 0.004), r=2, rough=0.25, glow=0.9)
    s.text("CH 1", 9, p + [32, 29], (0.008, 0.004, 0.002), side=1)
    s.text("BOX", 6, p + [84, 29], (0.008, 0.004, 0.002), side=-1)
    s.text("VOL", 3.4, p + [14, 7], WHITE)
    s.text("CHANNEL", 3.4, p + [102, 7], WHITE)
    s.text("KELDRIX", 4.2, p + [58, 7], WHITE, stroke=0.2)
    p, z = place("bottle")
    s.box(p + z / 2, z, PAPER, rough=0.45)
    s.box(p + [z[0] / 2, z[1] - 7], (z[0], 14), "red", rough=0.45)
    s.text("OSTRIVANE", 8.0, p + [5, z[1] - 7], WHITE, stroke=0.2, side=1)
    s.text("FIRE SYSTEM", 6.0, p + [z[0] - 5, z[1] - 7], WHITE, side=-1)
    s.text("FS-4   4.0 L   FOAM", 5.0, p + [5, 32], INK, side=1)
    for i, t in enumerate(("1  CHECK THE GAUGE BEFORE EACH RUN", "2  PULL THE PIN ONLY IN THE CAR", "3  SERVICE EVERY 2 YEARS")):
        s.text(t, 3.0, p + [5, 23 - 5.6 * i], INK, stroke=0.15, side=1)
    barcode(s, p + [z[0] - 34, 5], (28, 11), 4)
    # where the marshals pull: a white E in a red disc, and the spark in a blue triangle
    p, z = place("exit")
    s.box(p + z / 2, z, PAPER, r=3)
    s.ring(p + z / 2, 0, 18, "red", rough=0.4)
    s.text("E", 22, p + z / 2, WHITE, stroke=0.2)
    p, z = place("cutoff")
    s.box(p + z / 2, z, PAPER, r=3)
    s.area([p + [2.5, 4], p + [37.5, 4], p + [20, 35.5]], (0.015, 0.09, 0.42), rough=0.4)
    s.line([p + [23, 27], p + [16.5, 17], p + [23, 17], p + [18, 7]], 2.4, "red")
    p, z = place("belt")
    s.box(p + z / 2, z, PAPER, rough=0.6)
    s.box(p + [z[0] / 2, z[1] - 7], (z[0], 14), (0.004, 0.15, 0.17))
    s.text("SORVANE", 6.0, p + [z[0] / 2, z[1] - 7], WHITE, stroke=0.2)
    for i, t in enumerate(("6 POINTS", "50 MM", "MADE 04.2026", "GOOD UNTIL", "31.12.2031")):
        s.text(t, 3.6, p + [z[0] / 2, 40 - 6.4 * i], INK, stroke=0.16)
    barcode(s, p + [8, 3], (28, 6), 5)
    p, z = place("seat")
    s.box(p + z / 2, z, (0.012, 0.012, 0.013), rough=0.6)
    s.frame(p + z / 2, z - 2, 0.5, (0.006, 0.19, 0.22), r=2)
    s.text("SORVANE", 7.2, p + z / 2 + [0, 3], WHITE, stroke=0.2)
    s.text("SEAT R-ONE  SIZE L", 3.0, p + [z[0] / 2, 6], SOFT)
    p, z = place("fuel")
    s.box(p + z / 2, z, (0.62, 0.36, 0.012), rough=0.45)
    s.box(p + [z[0] / 2, z[1] - 11], (z[0] - 6, 16), INK)
    s.text("FUEL CELL", 9.5, p + [z[0] / 2, z[1] - 11], (0.62, 0.36, 0.012), stroke=0.2)
    s.text("RACE FUEL ONLY", 6.4, p + [z[0] / 2, 34], INK, stroke=0.18)
    s.text("NO SPARKS  NO FLAMES", 4.2, p + [z[0] / 2, 23], INK)
    s.text("VENT BEFORE OPENING", 4.2, p + [z[0] / 2, 14], INK)
    s.text("OSTRIVANE FC-110", 3.0, p + [z[0] / 2, 6], INK, stroke=0.15)
    p, z = place("open")
    s.box(p + z / 2, z, (0.012, 0.012, 0.013))
    s.text("OPEN", 7, p + [6, 7], WHITE, side=1)
    s.line([p + [34, 7], p + [52, 7]], 1.8, "red")
    s.line([p + [47, 11], p + [53, 7], p + [47, 3]], 1.8, "red")
    p, z = place("drink")
    s.box(p + z / 2, z, (0.012, 0.012, 0.013))
    s.text("DRINK", 8, p + [8, 17], WHITE, side=1)
    s.text("1.0 L", 5, p + [8, 7], (0.02, 0.45, 0.50), side=1)
    p, z = place("air")
    s.box(p + z / 2, z, (0.012, 0.012, 0.013))
    s.text("COOL AIR", 5, p + z / 2, WHITE)
    p, z = place("fuses")
    s.box(p + z / 2, z, PAPER, rough=0.5)
    for i, t in enumerate(("PUMP 1", "PUMP 2", "FAN", "ECU", "DASH", "LIGHTS", "RAIN", "WIPER", "RADIO", "COOLER", "GEARBOX", "SPARE")):
        c = p + [16 + 32 * (i % 3), z[1] - 6 - 10.6 * (i // 3)]
        s.frame(c, (30, 9.4), 0.4, INK, r=1)
        s.box(c - [12, 0], (4.5, 7), ("red", "blue", "yellow", "green")[(i * 5 + i // 3) % 4], r=0.8)
        s.text(t, 3.0, c + [3, 0], INK, stroke=0.16)
    p, z = place("lamp")
    s.box(p + z / 2, z, (0.62, 0.60, 0.54), rough=0.35, glow=1.0)
    k, x, y = s.window(*p, *(p + z))
    s.high[k] = 0.4 * np.abs((x / 3) % 1 - 0.5)
    s.col[k] *= (0.86 + 0.28 * np.abs((x / 3) % 1 - 0.5))[..., None]
    for name, words in (("eng", "ENGINE"), ("rear", "REAR"), ("dash", "DASH"), ("radio_tag", "RADIO")):
        p, z = place(name)
        s.box(p + z / 2, z, PAPER)
        s.text(words, 4.4, p + z / 2, INK, stroke=0.18)


def pictures():
    s = Sheet(SIZE, TEXEL)
    panel(s)
    labels(s)
    return s.pictures("lc_print", glow=True)
