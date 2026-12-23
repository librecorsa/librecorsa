"""
#88 Dornvek Carbon: a car that shows what it's made of. The cloth is spread-tow carbon, wide flat ribbons woven over and under, laid along the car and
lacquered; over it satin black, one bright green, and a grey for the small print. The green follows the body: a blade that starts at the oval, runs back
under the flank's crease and climbs with it into the haunch.

With every mark an entry wears: start numbers on the doors, the bonnet, the windscreen and the roof, class and series plates, the drivers, the partners, the
tyre's name at all four corners, and the small print. All names are invented.
"""
import math

import numpy as np
import skia

import paint_type as T
from paint_canvas import band, drawing, soft

BLACK, GREEN, GREY, WHITE = "#141820", "#b8e61e", "#8d98a8", "#eef1f4"
DARK = "#0d1015"
TOW = 0.016                        # the width of one ribbon of the cloth
DRIVERS = ("KESTRELL", "MIROWEN", "ORDWICK")


# ---------------------------------------------------------------------------------------------------------------------
# The cloth
# ---------------------------------------------------------------------------------------------------------------------
def weave(c, cover):
    """Spread-tow carbon over the texels `cover` says: a plain weave of ribbons TOW wide, square to each other and at 45 degrees to the car. Those that run one way catch the
    light while the others stay dark; each has the faint streaks of its fibres, and a thin dark line where it dives under the next"""
    # flat coordinates along the skin: from the side for the flanks, from above for the top, from ahead for the nose
    n = np.abs(c.N)
    side, front = (n[:, 0] > 0.62), (n[:, 1] > 0.75)
    u = np.where(front & ~side, c.x, c.y)
    v = np.where(side, c.z, np.where(front, c.z, c.x))
    a, b = (u + v) / math.sqrt(2) / TOW, (u - v) / math.sqrt(2) / TOW
    i, j = np.floor(a), np.floor(b)
    fa, fb = a - i, b - j
    warp = (i + j) % 2 == 0
    across = np.where(warp, fa, fb)                                  # over the ribbon that lies on top
    along = np.where(warp, fb, fa)
    rng = np.random.default_rng(8)
    fibre = rng.random(4096).astype(np.float32)
    lane = np.where(warp, i, j) * 13 + np.floor(across * 13)
    streak = fibre[(lane.astype(int) * 7) % 4096]
    edge = np.minimum(np.minimum(across, 1 - across), np.minimum(along, 1 - along)) * TOW
    gap = soft(0.0009 - edge, 0.0012)
    round_ = 1 - (2 * across - 1) ** 2 * 0.25
    tone = np.where(warp, 0.034, 0.0125) * (0.80 + 0.40 * streak) * round_ * (1 - 0.72 * gap)
    colour = tone[:, None] * np.array([0.93, 1.0, 1.10], np.float32)
    c.lay(cover, colour, coat=1.0, rough=np.where(warp, 0.32, 0.42), metal=0.25)


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def art(mark, colours, texel=0.0005):
    return drawing([(p, colours[min(k, len(colours) - 1)]) for p, k in mark], texel).fine(0.001)


def text(s, tall, colour, face="petch", **kw):
    """A line of text `tall` mm high"""
    return drawing([(T.words(s, tall, face, **kw), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def number(tall, colour=WHITE, text_="88"):
    return drawing([(T.words(text_, tall, "wide", stretch=0.86, spread=-0.03, lean=0.10), colour)]).fine(0.001)


def plate(tall=250):
    """The door's panel: the number, the class over it, the series under it, and the drivers' names as the rules want them"""
    w, h = 1.56 * tall, 1.02 * tall
    items = [(T.rounded(0, 0, w, h, 0.05 * tall), DARK), (T.moved(T.words("88", 0.60 * tall, "wide", stretch=0.92, spread=-0.03, lean=0.10), 0, 0.035 * tall), WHITE)]
    items += [(T.polygon([(-w / 2 + 0.05 * tall, h / 2), (-0.02 * tall, h / 2), (-0.07 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.05 * tall)]), GREEN)]
    items += [(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, h / 2 - 0.0635 * tall), DARK), (T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, h / 2 - 0.0635 * tall), DARK),
              (T.moved(T.words("LIBRECORSA GT", 0.050 * tall, "wide"), w / 2 - 0.34 * tall, h / 2 - 0.0635 * tall), WHITE)]
    foot = -h / 2 + 0.072 * tall
    items += [(T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.006 * tall, 0), GREY)]
    for x, d in zip((-0.51, 0.0, 0.51), DRIVERS):
        items.append((T.moved(T.words(d, 0.062 * tall, "petch", spread=0.04), x * tall, foot), WHITE))
    return drawing(items, 0.00025).fine(0.001)


def arrow(tall):
    """An arrow that points up"""
    return T.polygon([(-0.17 * tall, -0.5 * tall), (0.17 * tall, -0.5 * tall), (0.17 * tall, 0.02 * tall), (0.42 * tall, 0.02 * tall), (0, 0.5 * tall), (-0.42 * tall, 0.02 * tall), (-0.17 * tall, 0.02 * tall)])


def turned(path, deg):
    p = skia.Path(path)
    p.transform(skia.Matrix.RotateDeg(deg))
    return p


def note(lines, tall, colour=WHITE, sign=None):
    """Small print of a few lines, one under the other, with an arrow (degrees) to its right"""
    items, w = [], 0
    for i, s in enumerate(lines):
        p = T.words(s, tall, "petch-6", spread=0.07, side=1)
        w = max(w, T.size(p)[0])
        items.append((T.moved(p, 0, (len(lines) / 2 - 0.5 - i) * 1.65 * tall), colour))
    if sign is not None:
        k = max(1.65 * tall * len(lines), 1.8 * tall)
        items.append((T.moved(turned(arrow(k), sign), w + 0.75 * k, 0), GREEN))
        w += 1.3 * k
    return drawing([(T.moved(p, -w / 2), q) for p, q in items], 0.00025).fine(0.001)


def jack(tall=34):
    return drawing([(T.polygon([(-0.55 * tall, -0.45 * tall), (0.55 * tall, -0.45 * tall), (0, 0.5 * tall)]), GREEN)], 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def shapes(c, lines):
    q = np.stack([np.abs(c.x), c.y, c.z], 1)
    over, _s = lines["crest"](q)
    under, _s = lines["crease"](q, 0.6)
    oval, _s = lines["oval"](c.P)
    oval = np.abs(oval)
    ring, _s = lines["ring"](c.P)
    ring = np.abs(ring)
    c.lay(1.0, BLACK, coat=0.0, rough=0.40, metal=0.0)
    # carbon: all that faces up between the crests, and the rear quarters from the door's rear edge on
    t = c.y - 0.40 * (c.z - 0.60)
    quarter = soft(t - 0.70) * c.on("quarter")
    weave(c, np.maximum(np.maximum(soft(over - 0.030) * ~c.on("roof", "hatch", "banner"), quarter), c.on("plate")))
    # satin black along the bonnet's middle, between the exits, as wide as its raised centre
    middle = 0.415 + 0.145 * (c.y + 1.95)
    c.lay(soft(middle - 0.012 - np.abs(c.x)) * c.on("bonnet") * soft(over - 0.030), BLACK, coat=0.0, rough=0.40, metal=0.0)
    gloss = dict(coat=1.0, rough=0.26, metal=0.0)
    c.lay(band(np.abs(c.x) - middle, -0.012, -0.004) * c.on("bonnet") * soft(over - 0.030), GREEN, **gloss)
    # the blade: from the oval's edge round the nose, over the wheel opening, along the crease and up into the haunch
    c.lay(band(oval, 0.014, 0.050) * c.on("nose") * (c.N[:, 1] < -0.45), GREEN, **gloss)
    blade = 0.012 + 0.052 * np.clip((c.y + 1.0) / 1.65, 0, 1) ** 1.3
    c.lay(band(-under, 0.004, 0.004 + blade) * c.on("door", "cheek"), GREEN, **gloss)
    c.lay(band(over, 0.012, 0.022), GREEN, **gloss)
    slash = band(t, 0.700, 0.745) * c.on("quarter") * soft(-over + 0.012)
    c.lay(slash, GREEN, **gloss)
    # the bumper's face round the lamp in the same satin black
    c.lay(1.0, BLACK, c.on("tail"), coat=0.0, rough=0.40, metal=0.0)
    # the deck's lip over the lamp, and the mirrors
    c.lay(soft(0.052 - ring) * c.on("deck", "quarter"), GREEN, **gloss)
    c.lay(1.0, GREEN, c.on("mirror"), **gloss)
    c.lay(soft(c.z - 1.006 - 0.06 * (c.y - 2.18)) * c.on("plate"), GREEN, **gloss)               # the wing's end plates, but for their foot
    c.lay(1.0, GREEN, c.on("banner"), **gloss)


def marks(c):
    vinyl = dict(coat=1.0, rough=0.30, metal=0.0)
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**vinyl, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**vinyl, **kw})
    title = lambda tall, colour: drawing([(T.words("DORNVEK", tall, "wide", lean=0.16, spread=0.02), colour)]).fine(0.001)
    # numbers and plates
    flank(plate(226), 0.050, 0.663)
    above(number(280), 0, -0.99)
    c.on_roof(number(400), **vinyl)
    # the title partner
    flank(title(104, WHITE), 0.060, 0.340)
    above(title(60, DARK), 0, -0.040, only=("banner",))
    flank(title(27, DARK), 2.176, 1.054, only=("plate",))
    above(number(52, DARK), 0.420, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 16, DARK, "wide"), -0.420, -0.045, only=("banner",))
    flank(text("   ".join(DRIVERS), 20, WHITE, "petch", spread=0.06), 0.300, 1.137, flat=False, only=("roof",), least=0.25)
    for s in (1, -1):
        c.ahead(art(T.tarvane(24), (WHITE, GREEN)), 0.690 * s, 0.350, **vinyl)
    # the partners: ahead of the door, behind it, round the bonnet
    flank(art(T.tarvane(40), (WHITE, GREEN)), -1.35, 0.752, only=("wing",))
    flank(art(T.mordane(34), (WHITE, GREEN)), -0.70, 0.640, only=("wing",))
    flank(art(T.solvrik(34), (WHITE, GREEN)), -0.68, 0.572, only=("wing",))
    flank(art(T.keldrix(30), (WHITE, GREEN)), -0.66, 0.705, only=("wing",))
    flank(art(T.brevorn(44), (WHITE, GREEN)), 1.90, 0.812, only=("quarter",))
    flank(art(T.koldbrik(30), (WHITE, GREEN)), 1.90, 0.740, only=("quarter",))
    flank(art(T.skorvek(26), (WHITE, GREEN)), 1.90, 0.682, only=("quarter",))
    flank(art(T.tarvane(32), (WHITE, GREEN)), 1.905, 0.545, only=("quarter",))
    for s in (1, -1):
        above(art(T.nykvek(22), (WHITE, GREEN)), 0.27 * s, -1.90, only=("bonnet",))
    above(art(T.sorvane(30), (WHITE, GREEN)), 0, 1.76, behind=True, only=("deck",))
    # the small print (the signs for the marshals and the crew at the eyes, the switches and the handles belong to the car: hardware.py)
    flank(note(("MIN 1.35 BAR COLD", "95 BAR AIR JACKS"), 8, GREY), 0.90, 0.300, only=("quarter",))
    flank(note(("LIFT HERE",), 8, GREY), 0.500, 0.240, only=("door",))
    flank(jack(26), 0.500, 0.262, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, WHITE, 0), 0.0, 0.265, only=("roof", "hatch"))
    above(note(("RACE FUEL ONLY",), 10, WHITE), 0.79, 1.165, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, GREY), 0.44 * s, -1.975, only=("bonnet",))
        above(note(("NO STEP",), 10, GREY), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 007", "BUILT FOR LIBRECORSA GT"), 9, GREY), 0.0, -0.80, only=("bonnet",))


def dornvek(c, lines):
    shapes(c, lines)
    marks(c)

