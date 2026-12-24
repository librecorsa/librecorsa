"""
#62 Keldberg GT: a works car of the old school. A cream band goes round the car behind the nose, the whole tail is cream, so that the pits know it from afar, and its
numbers stand on cream discs. One copper coachline runs along the crest, all the way from nose to tail, and ties the bands together.

Dark green metallic, cream and copper lying on it under lacquer. Under the crease the green is woven: rows of fir boughs, laid along the crease, that differ
from the paint round them mostly by their shine. All names are invented.
"""
import numpy as np
import skia

import paint_type as T
from livery_alp import MATT, note
from livery_dornvek import art
from livery_halvorn import FLAT, one, plate, words
from paint_canvas import band, drawing, soft

# (green and cream are a little warmer and deeper than they are to look: blue sky and bright sun take that away again)
PINE, FOREST, BOUGH, CREAM, COPPER, INK = "#15452b", "#0d2c1c", "#1d5238", "#e9dabb", "#c87d42", "#0c2f1f"
# no lacquer over the green: seen at a slant it mirrors the bright sky, and that is what made the paint milky (the flake didn't)
FLAKE = dict(coat=0.0, rough=0.28, metal=0.42)
GLOSS = dict(coat=1.0, rough=0.26, metal=0.0)
LEAF = dict(coat=1.0, rough=0.24, metal=0.85)          # copper leaf
VINYL = dict(coat=1.0, rough=0.30, metal=0.0)
NUMBER, TEAM, DRIVERS = "62", "KELDBERG", ("QUENHOLT", "HETHRILL", "DUNMARROW")
BAND, TAIL = (-1.985, -1.685), 1.700                   # where the nose's band starts and ends, and where the tail's cream starts


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def figures(tall):
    return T.words(NUMBER, tall, "black", stretch=1.02, spread=0.0)


def team(tall, spread=0.14):
    return T.words(TEAM, tall, "bold", stretch=1.12, spread=spread)


def badge(t):
    """The team's sign: two peaks in a ring. [(outline, which colour)]"""
    ring, inside = skia.Path(), skia.Path()
    ring.addCircle(0, 0, 0.50 * t)
    inside.addCircle(0, 0, 0.44 * t)
    ring = skia.Op(ring, inside, skia.PathOp.kDifference_PathOp)
    peaks = T.polygon([(-0.60 * t, -0.24 * t), (-0.10 * t, 0.29 * t), (0.07 * t, 0.10 * t), (0.17 * t, 0.20 * t), (0.60 * t, -0.24 * t)])
    snow = skia.Path()
    T.ink("#000000", 0.035 * t).getFillPath(T.polygon([(x * t, y * t) for x, y in ((-0.34, 0.12), (-0.24, 0.06), (-0.16, 0.13), (-0.08, 0.04), (0.02, 0.11), (0.09, 0.05))], close=False), snow)
    clip = skia.Path()
    clip.addCircle(0, 0, 0.385 * t)
    peaks = skia.Op(skia.Op(peaks, snow, skia.PathOp.kDifference_PathOp), clip, skia.PathOp.kIntersect_PathOp)
    foot = skia.Op(T.rounded(0, -0.30 * t, t, 0.045 * t, 0), clip, skia.PathOp.kIntersect_PathOp)
    return [(ring, 0), (peaks, 1), (foot, 0)]


def wrenmoss(t):
    """Weatherproof cloth: a drop that runs off a thread"""
    drop = skia.Path()
    drop.moveTo(0, 0.62 * t)
    drop.cubicTo(0.12 * t, 0.30 * t, 0.36 * t, 0.12 * t, 0.36 * t, -0.16 * t)
    drop.cubicTo(0.36 * t, -0.62 * t, -0.36 * t, -0.62 * t, -0.36 * t, -0.16 * t)
    drop.cubicTo(-0.36 * t, 0.12 * t, -0.12 * t, 0.30 * t, 0, 0.62 * t)
    drop = skia.Op(drop, T.rounded(0, -0.12 * t, 2 * t, 0.10 * t, 0), skia.PathOp.kDifference_PathOp)
    return T.beside([(drop, 1)], T.words("Wrenmoss", 0.94 * t, "bold", spread=0.01), 0.24 * t)


def cavendry(t):
    """Tea: two leaves on a stem"""
    leaf = skia.Path()
    leaf.moveTo(0, -0.50 * t)
    leaf.cubicTo(0.55 * t, -0.35 * t, 0.62 * t, 0.15 * t, 0.50 * t, 0.50 * t)
    leaf.cubicTo(0.12 * t, 0.42 * t, -0.05 * t, 0.05 * t, 0, -0.50 * t)
    other = skia.Path(leaf)
    other.transform(skia.Matrix.MakeAll(-0.72, 0, -0.06 * t, 0, 0.72, -0.14 * t, 0, 0, 1))
    return T.beside([(leaf, 1), (other, 0)], T.words("CAVENDRY", 0.84 * t, "plain", spread=0.16), 0.26 * t)


def disc(c, r, away, where):
    """A cream disc with a copper line round it"""
    c.lay(soft(r - away) * where, CREAM, **GLOSS)
    c.lay(band(away, r + 0.010, r + 0.019) * where, COPPER, **LEAF)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def boughs(c, under, below):
    """Rows of fir boughs along the crease: in each the needles point ahead"""
    row, pitch = 0.066, 0.030
    f = (np.where(np.isfinite(under), -under, 0.0) / row) % 1.0
    t = ((c.y + 0.55 * np.abs(f - 0.5) * row * 2) / pitch) % 1.0
    needle = soft((0.25 - np.abs(t - 0.5)) * pitch) * soft((0.5 - np.abs(f - 0.5)) * row - 0.004) * soft(np.abs(f - 0.5) * row - 0.0012)
    c.lay(needle * below, BOUGH, coat=0.0, rough=0.44, metal=0.10)


def shapes(c, lines):
    q = np.stack([np.abs(c.x), c.y, c.z], 1)
    over, under = lines["crest"](q)[0], lines["crease"](q, 0.6)[0]
    c.lay(1.0, PINE, **FLAKE)
    below = soft(-under) * c.on("wing", "door", "cheek", "quarter") * (np.abs(c.y) < 1.0)          # (between the wheels: there the crease ends)
    c.lay(below, FOREST, **FLAKE)
    boughs(c, under, below)
    # the coachline along the crest: a broad line and a thin one
    c.lay(band(over, 0.020, 0.032), COPPER, **LEAF)
    c.lay(band(over, 0.040, 0.044), COPPER, **LEAF)
    # the bands, each between two copper lines
    y = c.y - 0.25 * (0.6 - c.z)
    round_ = ~c.on("roof", "hatch", "banner", "mirror", "plate", "wing_top", "wing_under")
    c.lay(band(y, *BAND) * round_, CREAM, **GLOSS)
    c.lay(band(y, BAND[1] + 0.012, BAND[1] + 0.024) * round_, COPPER, **LEAF)
    c.lay(band(y, BAND[0] - 0.024, BAND[0] - 0.012) * round_, COPPER, **LEAF)
    c.lay(soft(c.y - TAIL) * round_, CREAM, **GLOSS)
    c.lay(band(c.y, TAIL - 0.024, TAIL - 0.012) * round_, COPPER, **LEAF)
    c.lay(1.0, CREAM, c.on("tail", "mirror", "wing_top", "wing_under"), **GLOSS)
    c.lay(1.0, COPPER, c.lip(), **LEAF)
    # the discs under the numbers
    disc(c, 0.245, np.hypot(c.y - 0.050, c.z - 0.663), c.on("door") & (np.abs(c.x) > 0.5))
    disc(c, 0.235, np.hypot(c.x, c.y + 0.99), c.on("bonnet") & (c.N[:, 2] > 0.3))
    disc(c, 0.335, np.hypot(c.x, c.y - 0.60), c.on("roof", "hatch"))


def marks(c):
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**VINYL, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**VINYL, **kw})
    behind = lambda a, x, **kw: c.behind(a, x, **{**VINYL, **kw})
    # numbers and plates
    flank(plate(figures, DRIVERS, CREAM, INK, INK, CREAM, COPPER), 0.050, 0.663)
    above(one(figures(250), INK), 0, -0.99, **MATT)
    c.on_roof(one(figures(355), INK), **MATT)
    # the team
    flank(one(team(84), CREAM), 0.055, 0.312)
    above(art(badge(128), (COPPER, INK)), 0, -1.862, only=("bonnet",))
    c.ahead(one(team(23), CREAM), 0, 0.260, **VINYL)
    above(one(team(48), CREAM), 0, -0.040, only=("banner",))
    above(one(figures(52), CREAM), 0.420, -0.040, only=("banner",))
    above(words("LIBRECORSA GT", 16, CREAM, "wide"), -0.420, -0.045, only=("banner",))
    behind(one(T.words(TEAM, 84, "bold", stretch=0.90, spread=0.10), INK), 0, y=2.088, only=("wing_top",), **MATT)
    behind(one(team(92), INK), 0, y=2.260, only=("wing_under",), **MATT)
    above(art(badge(200), (COPPER, INK)), 0, 1.875, behind=True, only=("deck",), **FLAT)
    c.lay(1.0, PINE, c.on("plate"), **FLAKE)
    flank(art(badge(84), (COPPER, CREAM)), 2.202, 1.050, only=("plate",))
    flank(one(team(14), CREAM), 2.202, 0.988, only=("plate",))
    flank(words("  ".join(DRIVERS), 19, CREAM, spread=0.05), 0.355, 1.138, flat=False, only=("roof",), least=0.25)
    # partners
    light, dark = (CREAM, COPPER), (INK, COPPER)
    flank(art(T.tarvane(40), light), -1.35, 0.752, only=("wing",))
    flank(art(wrenmoss(32), light), -0.70, 0.700, only=("wing",))
    flank(art(cavendry(27), light), -0.70, 0.632, only=("wing",))
    flank(art(T.mordane(30), light), -0.70, 0.566, only=("wing",))
    flank(art(T.tarvane(30), dark), 1.915, 0.545, only=("quarter",), **MATT)
    # small print
    flank(note(("MIN 1.35 BAR COLD", "95 BAR AIR JACKS"), 8, CREAM), 0.90, 0.300, only=("quarter",))
    flank(note(("LIFT HERE",), 8, CREAM), 0.500, 0.240, only=("door",))
    flank(drawing([(T.polygon([(-14, -12), (14, -12), (0, 13)]), COPPER)], 0.00025).fine(0.001), 0.500, 0.262, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 9, INK, 0, INK), 0.0, 0.330, only=("roof", "hatch"))
    above(note(("RACE FUEL ONLY",), 10, CREAM), 0.79, 1.398, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, INK), 0.44 * s, -1.925, only=("bonnet",))
        above(note(("NO STEP",), 10, CREAM), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 062", "BUILT FOR LIBRECORSA GT"), 9, CREAM), 0.0, -0.735, only=("bonnet",))


def keldberg(c, lines):
    shapes(c, lines)
    marks(c)


VERSIONS = {"keldberg": keldberg}
