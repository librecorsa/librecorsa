"""
#44 Halvorn Endurance: the car drives out of the night. The line between night and day crosses it once, as it crosses the earth: up the nose beside the left lamp,
over the bonnet, the windscreen and the roof, and down over the right haunch. Ahead of it the car is midnight blue, behind it orange; so one side is day and the
other is night. On the night's side the stars are out, few at the line and more the further one goes. Along the foot of each side runs a thin line in the colour of
the other one.

Satin all over; only the light on the line is gloss. All names are invented.
"""
import numpy as np
import skia

import paint_type as T
from livery_alp import MATT, note
from livery_dornvek import art
from paint_canvas import band, drawing, linear, soft
from panels import sill_z

ORANGE, EMBER, NIGHT, DEEP, OFF, AMBER, HAZE = "#e05319", "#b93a0e", "#131b2e", "#0c1220", "#f1eee6", "#f7a823", "#41517a"
SATIN = dict(coat=0.0, rough=0.40, metal=0.35)          # (part metal, so that its reflections take on the colour)
DARK = dict(coat=0.0, rough=0.42, metal=0.6)
GLOSS = dict(coat=1.0, rough=0.26, metal=0.0)
FLAT = dict(coat=0.0, rough=0.62, metal=0.0)
VINYL = dict(coat=0.6, rough=0.34, metal=0.0)
NUMBER, TEAM, DRIVERS = "44", "HALVORN", ("ROVENSKAR", "TINDRELL", "MAELSTAD")

# the line: a plane through the car. AT: where it crosses the middle, 0.6 m up; ALONG: how far back it runs for each metre to the right; LEAN: how far forward for each
# metre up, as the rear pillar does
AT, ALONG, LEAN = 0.0, 1.88, 0.45
LIGHT = (0.090, 0.040)             # how wide the light on it is, at the nose and at the tail


def day(c):
    """How far behind the line each place lies, metres; below 0 it is night"""
    return (c.y + ALONG * c.x + LEAN * (c.z - 0.6) - AT) / np.sqrt(1 + ALONG ** 2 + LEAN ** 2)


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def slit(path, tall, at=0.36, high=0.065):
    """The team's letters and figures have the horizon in them: a slit all the way across"""
    b = path.computeTightBounds()
    return skia.Op(path, T.rounded(b.centerX(), b.centerY() + (at - 0.5) * tall, b.width() + 2, high * tall, 0), skia.PathOp.kDifference_PathOp)


def figures(tall):
    return slit(T.words(NUMBER, tall, "black", stretch=1.06, spread=0.02), tall, 0.372, 0.080)


def team(tall):
    return slit(T.words(TEAM, tall, "black", stretch=1.16, spread=0.05), tall)


def sun(tall):
    """The team's sign: half a sun over three bars of water that get shorter. [(outline, which colour)]"""
    p, r = skia.Path(), 0.56 * tall
    p.addCircle(0, 0, r)
    half = skia.Op(p, T.rounded(0, r / 2 + 0.03 * tall, 3 * r, r, 0), skia.PathOp.kIntersect_PathOp)
    bars = [T.rounded(0, -(0.06 + 0.17 * i) * tall, 2 * r * w, 0.085 * tall, 0) for i, w in enumerate((1.0, 0.68, 0.36))]
    return [(T.moved(half, 0, -0.06 * tall), 0), *((T.moved(b, 0, -0.06 * tall), 1) for b in bars)]


def lumivane(t):
    """Headlamps: a lens and the beam it throws"""
    lens, r = skia.Path(), 0.50 * t
    lens.addCircle(0, 0, r)
    lens = skia.Op(lens, T.rounded(r, 0, 2 * r, 3 * r, 0), skia.PathOp.kDifference_PathOp)
    rays = [(T.polygon([(0.10 * t, y * t - 0.07 * t), (w * t, y * t * 1.25 - 0.07 * t), (w * t, y * t * 1.25 + 0.07 * t), (0.10 * t, y * t + 0.07 * t)]), 1) for y, w in ((0.34, 0.55), (0, 0.72), (-0.34, 0.55))]
    return T.beside([(lens, 0), *rays], T.words("Lumivane", 0.92 * t, "bold", spread=0.02), 0.24 * t)


def nordhexa(t):
    """Batteries: six cells in a ring"""
    cell = lambda x, y, r: T.polygon([(x + r * np.cos(k), y + r * np.sin(k)) for k in np.radians(np.arange(30, 390, 60))])
    ring = [(cell(0.40 * t * np.cos(k), 0.40 * t * np.sin(k), 0.20 * t), i % 3 == 0) for i, k in enumerate(np.radians(np.arange(0, 360, 60)))]
    return T.beside([(p, int(k)) for p, k in ring], T.words("NORDHEXA", 0.86 * t, "petch", spread=0.10), 0.26 * t)


def one(path, colour, texel=0.0005):
    return drawing([(path, colour)], texel).fine(0.001)


def words(s, tall, colour, face="petch", **kw):
    return one(T.words(s, tall, face, **kw), colour, 0.00025 if tall < 24 else 0.0005)


def plate(figure, drivers, ground, ink, tab, on_tab, line, tall=226):
    """The door's panel, as large as on every car and with the same things on it: class and series over the number, the drivers under it"""
    w, h = 1.56 * tall, 1.02 * tall
    items = [(T.rounded(0, 0, w, h, 0), ground), (T.moved(figure(0.60 * tall), 0, 0.035 * tall), ink)]
    items += [(T.polygon([(-w / 2, h / 2), (-0.02 * tall, h / 2), (-0.0825 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall)]), tab)]
    items += [(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, h / 2 - 0.0635 * tall), on_tab), (T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, h / 2 - 0.0635 * tall), on_tab),
              (T.moved(T.words("LIBRECORSA GT", 0.046 * tall, "wide"), w / 2 - 0.355 * tall, h / 2 - 0.0635 * tall), ink)]
    items += [(T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.006 * tall, 0), line)]
    # the names stand as far apart from each other, whatever their lengths, with an upright between them, and end where the line does
    names = [T.words(d, 0.050 * tall, "petch", spread=0.03, side=1) for d in drivers]
    wide = [T.size(p)[0] for p in names]
    x, gap = -w / 2 + 0.05 * tall, (w - 0.10 * tall - sum(wide)) / 2
    for p, k in zip(names, wide):
        items.append((T.moved(p, x, -h / 2 + 0.072 * tall), ink))
        x += k + gap
        if x < w / 2:
            items.append((T.rounded(x - gap / 2, -h / 2 + 0.072 * tall, 0.008 * tall, 0.062 * tall, 0), line))
    return drawing(items, 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def stars(c, over, d):
    """Stars on the night's side: one at most in each square of the skin, more and larger ones the further from the line"""
    side = c.on("door", "cheek", "quarter", "wing")
    u, v = np.where(side, over, c.x), np.where(c.on("nose"), c.z + 9, c.y)
    cell = 0.075
    i, j = np.floor(u / cell).astype(np.int64), np.floor(v / cell).astype(np.int64)
    a, b, size, chance = np.random.default_rng(44).random((8192, 4)).astype(np.float32)[((i * 73856093) ^ (j * 19349663) ^ (side * 83492791)) % 8192].T
    x, y = (i + 0.15 + 0.7 * a) * cell - u, (j + 0.15 + 0.7 * b) * cell - v
    out = chance < 0.75 * np.clip((-d - 0.16) / 1.3, 0, 1) ** 0.7
    c.lay(soft(0.0012 + 0.0030 * size ** 4 - np.hypot(x, y)) * out, np.where((size > 0.80)[:, None], linear(OFF), linear(HAZE)), **SATIN)


def shapes(c, lines):
    over, under = lines["crest"](np.stack([np.abs(c.x), c.y, c.z], 1))[0], lines["crease"](np.stack([np.abs(c.x), c.y, c.z], 1), 0.6)[0]
    d = day(c)
    # each half has a deeper tone under the crease, and the tail has it under the lamp's middle
    below = np.maximum(soft(-under) * c.on("wing", "door", "cheek", "quarter") * (np.abs(c.y) < 1.0), soft(0.670 - c.z) * (c.on("tail") | (c.on("quarter") & (c.y > 1.0))))
    c.lay(1.0, NIGHT, **DARK)
    c.lay(below, DEEP, **DARK)
    stars(c, over, d)
    c.lay(soft(d), ORANGE, **SATIN)
    c.lay(soft(d) * below, EMBER, **SATIN)
    # each side has a line in the other's colour along its foot, from wheel to wheel
    foot = band(c.z - sill_z(c.y).astype(np.float32), 0.018, 0.034) * c.on("door", "cheek", "quarter") * (np.abs(c.N[:, 0]) > 0.3) * (np.abs(c.y) < 1.0)
    c.lay(foot * (c.x > 0), NIGHT, **DARK)
    c.lay(foot * (c.x < 0), ORANGE, **SATIN)
    # the light on the line, and one first ray ahead of it
    wide = LIGHT[0] + (LIGHT[1] - LIGHT[0]) * np.clip((c.y + 2.0) / 3.0, 0, 1)
    c.lay(band(-d, 0.0, wide), OFF, **GLOSS)
    c.lay(band(-d, 1.35 * wide, 1.55 * wide), AMBER, **GLOSS)
    c.lay(1.0, NIGHT, c.on("banner", "plate", "wing_top", "wing_under"), **DARK)
    c.lay(1.0, AMBER, c.lip(), **GLOSS)


def marks(c):
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**VINYL, **kw})
    film = lambda ink: MATT if ink == NIGHT else VINYL          # (dark marks are matt, or the sky would turn them grey)
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**VINYL, **kw})
    behind = lambda a, x, **kw: c.behind(a, x, **{**VINYL, **kw})
    right, left = dict(sides=(-1,)), dict(sides=(1,))
    # numbers and plates: the right door is the night's
    flank(plate(figures, DRIVERS, NIGHT, OFF, AMBER, NIGHT, HAZE), 0.050, 0.663, **left)
    flank(plate(figures, DRIVERS, OFF, NIGHT, ORANGE, NIGHT, HAZE), 0.050, 0.663, **right)
    above(one(figures(280), OFF), 0, -0.99)
    c.on_roof(one(figures(400), NIGHT), **MATT)
    # the team
    flank(one(team(98), OFF), 0.055, 0.345)
    above(art(sun(120), (ORANGE, OFF)), 0, -1.985, only=("bonnet",))
    above(one(team(56), OFF), 0, -0.040, only=("banner",))
    above(one(figures(52), AMBER), 0.420, -0.040, only=("banner",))
    above(words("LIBRECORSA GT", 16, OFF, "wide"), -0.420, -0.045, only=("banner",))
    behind(one(T.words(TEAM, 88, "black", stretch=0.94, spread=0.05), OFF), 0, y=2.088, only=("wing_top",))
    behind(one(team(94), OFF), 0, y=2.260, only=("wing_under",))
    above(art(sun(170), (OFF, NIGHT)), 0, 1.885, behind=True, only=("deck",), **FLAT)
    above(words("ENDURANCE", 22, NIGHT, "petch", spread=0.42), 0, 2.035, behind=True, only=("deck",), **MATT)
    c.ahead(one(team(23), OFF, 0.00025), 0, 0.260, **VINYL)
    flank(art(sun(74), (ORANGE, OFF)), 2.202, 1.046, only=("plate",))
    flank(one(team(15), OFF), 2.202, 0.988, only=("plate",))
    # the drivers on the roof's edge
    names = lambda ink: words("  ".join(DRIVERS), 19, ink, spread=0.05)
    flank(names(NIGHT), 0.355, 1.138, flat=False, only=("roof",), least=0.25, **left, **MATT)
    flank(names(OFF), 0.355, 1.138, flat=False, only=("roof",), least=0.25, **right)
    # partners: dark on the day's side, light on the night's
    for s, inks in ((1, (NIGHT, OFF)), (-1, (OFF, ORANGE))):
        it = dict(sides=(s,), **film(inks[0]))
        flank(art(T.tarvane(40), inks), -1.35, 0.752, only=("wing",), **it)
        flank(art(lumivane(32), inks), -0.70, 0.700, only=("wing",), **it)
        flank(art(nordhexa(30), inks), -0.70, 0.632, only=("wing",), **it)
        flank(art(T.solvrik(30), inks), -0.70, 0.566, only=("wing",), **it)
    # (behind the rear wheel, on the right, the line comes down: there is only room above, so the long name stands on top there)
    flank(art(T.brevorn(40), (NIGHT, OFF)), 1.90, 0.805, only=("quarter",), **left, **MATT)
    flank(art(T.keldrix(26), (NIGHT, OFF)), 1.90, 0.742, only=("quarter",), **left, **MATT)
    flank(art(T.tarvane(30), (OFF, AMBER)), 1.910, 0.545, only=("quarter",), **left)
    flank(art(T.tarvane(30), (NIGHT, OFF)), 1.955, 0.822, only=("quarter",), **right, **MATT)
    flank(art(T.brevorn(34), (NIGHT, OFF)), 1.955, 0.754, only=("quarter",), **right, **MATT)
    flank(art(T.keldrix(22), (NIGHT, OFF)), 1.955, 0.700, only=("quarter",), **right, **MATT)
    c.ahead(art(T.tarvane(24), (OFF, AMBER)), -0.690, 0.350, **VINYL)
    # small print
    for s, ink in ((1, NIGHT), (-1, OFF)):
        flank(note(("MIN 1.35 BAR COLD", "95 BAR AIR JACKS"), 8, OFF), 0.90, 0.316, only=("quarter",), sides=(s,))
        flank(note(("LIFT HERE",), 8, OFF), 0.520, 0.284, only=("door",), sides=(s,))
        flank(drawing([(T.polygon([(-14, -12), (14, -12), (0, 13)]), AMBER)], 0.00025).fine(0.001), 0.520, 0.306, only=("door",), sides=(s,))
        above(note(("NO STEP",), 10, ink), 0.84 * s, -0.98, only=("wing",), **film(ink))
        above(note(("PRESS TO RELEASE",), 7, OFF), 0.44 * s, -1.975, only=("bonnet",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, NIGHT, 0, NIGHT), 0.0, 0.265, only=("roof", "hatch"), **MATT)
    above(note(("RACE FUEL ONLY",), 10, NIGHT), 0.79, 1.398, only=("quarter",), **MATT)
    above(note(("LC-GT3  CHASSIS 044", "BUILT FOR LIBRECORSA GT"), 9, OFF), 0.0, -0.80, only=("bonnet",))


def halvorn(c, lines):
    shapes(c, lines)
    marks(c)


VERSIONS = {"halvorn": halvorn}
