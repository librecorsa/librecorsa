"""
#5 LibreCorsa Echo: a white car in which two sounds meet. One spreads from the oval in the nose, the other from the lamp in the tail; each starts as a broad petrol
field and runs on in five rings, every one narrower, lighter and further from the last, until both have died away and the door stays white.
The start number on the roof sends out a ring of its own.

Finish: the rings are metallic under gloss, the white is plain gloss, and past the last ring the waves run on as satin in the white, to be
seen only where light falls along the car. All names are invented.
"""
import math

import numpy as np
import skia
from scipy.spatial import ConvexHull, cKDTree

import paint_type as T
from livery_crest import AQUA, BLACK, DEEP, GLOSS, GREY, METAL, SATIN, PETROL, TEAL, WHITE, note, plate, wedge, wordmark
from livery_dornvek import art, text
from paint_canvas import band, drawing, linear, soft

DRIVERS = ("ELSWITHE", "QUILLORAN", "ASHKELBY")
# the rings, from the oval and from the lamp: metres from its edge, where each starts and ends. The narrowest is 18 mm: it still covers a pixel at 25 m
FRONT = ((0.030, 0.158), (0.190, 0.268), (0.312, 0.370), (0.430, 0.472), (0.550, 0.580), (0.682, 0.700))
REAR = ((0.098, 0.284), (0.318, 0.404), (0.450, 0.508), (0.568, 0.610), (0.688, 0.718), (0.820, 0.838))
SHADES = (PETROL, "#006874", TEAL, "#0d8f9b", "#239fa9", "#3aadb5")


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def figure(tall, text_="5"):
    return T.words(text_, tall, "wide", stretch=0.96, lean=0.10)


def grown(path, by):
    """An outline pushed out all round by `by` mm, or drawn in where it's below 0"""
    pen, p = T.ink("#000000", 2 * abs(by), join=skia.Paint.kRound_Join), skia.Path()
    if by > 0:
        pen.setStyle(skia.Paint.kStrokeAndFill_Style)
        pen.getFillPath(path, p)
        return skia.Simplify(p)
    pen.getFillPath(path, p)
    return skia.Op(path, skia.Simplify(p), skia.PathOp.kDifference_PathOp)


def hull(path, n=600):
    """The shape a rubber band round an outline would take"""
    m = skia.PathMeasure(path, False)
    q = []
    while True:
        q += [m.getPosTan(t)[0] for t in np.linspace(0, m.getLength(), n)]
        if not m.nextContour():
            break
    q = np.array([(k.x(), k.y()) for k in q])
    return T.polygon([tuple(map(float, k)) for k in q[ConvexHull(q).vertices]])


def number(tall, colour, ring=None):
    """The start number; with `ring` a colour, one ring round it, which doesn't follow the figure into its gaps"""
    p, items = figure(tall), []
    if ring:
        far = hull(p)
        items.append((skia.Op(grown(far, 0.145 * tall), grown(far, 0.085 * tall), skia.PathOp.kDifference_PathOp), ring))
    return drawing([*items, (p, colour)]).fine(0.001)


def tessevar(t):
    """Race data: a triangle laid out of small ones, and the name set wide"""
    h = 1.10 * t
    w = h / math.sin(math.radians(60))
    tri = lambda x, y, k: T.polygon([(x - k * w / 2, y), (x + k * w / 2, y), (x, y + k * h)])
    sign = [(tri(-w / 4, -h / 2, 0.45), 0), (tri(w / 4, -h / 2, 0.45), 1), (tri(0, 0.02 * h, 0.45), 0)]
    return T.beside(sign, T.words("TESSEVAR", t, "wide-6", spread=0.10), 0.26 * t)


def marrowick(t):
    """Watches: a dial at ten past ten, and the name in light capitals with room between them"""
    ring, hole = skia.Path(), skia.Path()
    ring.addCircle(0, 0, 0.62 * t)
    hole.addCircle(0, 0, 0.51 * t)
    dial = skia.Op(ring, hole, skia.PathOp.kDifference_PathOp)
    hands = skia.Path()
    p = T.polygon([(-0.24 * t, 0.17 * t), (0, 0), (0.30 * t, 0.20 * t)], close=False)
    T.ink("#000000", 0.11 * t, join=skia.Paint.kMiter_Join).getFillPath(p, hands)
    dial = skia.Op(dial, T.rounded(0, 0.66 * t, 0.22 * t, 0.16 * t, 0), skia.PathOp.kUnion_PathOp)
    return T.beside([(dial, 0), (hands, 1)], grown(T.words("MARROWICK", 0.92 * t, "plain", spread=0.17), 0.028 * t), 0.42 * t)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def shapes(c, lines):
    c.lay(1.0, WHITE, **GLOSS)
    front, rear = (np.abs(lines[k](c.P)[0]) for k in ("oval", "ring"))
    ahead = c.y < 0.25
    for d, rings, here in ((front, FRONT, ahead), (rear, REAR, ~ahead)):
        for (a, b), shade in zip(rings, SHADES):
            a = np.where(c.on("plate") & (a == rings[0][0]), 0.0, a)         # (the end plates' foot is all of the first)
            c.lay(band(d, a, b) * here, shade, **(DEEP if shade == PETROL else METAL))
        # past the last ring: the same wave in the shine alone
        for i in range(6):
            a = rings[-1][1] + 0.130 + 0.150 * i
            c.lay(band(d, a, a + 0.022) * here, "#e9edef", coat=0.0, rough=0.46, metal=0.0)
    # the lamp itself: the first ring lies right round it. No ring runs over the wing, it stays white and carries the title over a teal lip
    c.lay(1.0, WHITE, c.on("tail", "wing_top"), **GLOSS)
    c.lay(1.0, WHITE, c.on("wing_under"), **SATIN)                       # (in gloss it would only show the road)
    face = np.nonzero(c.on("tail") & (c.N[:, 1] > 0.1))[0]               # (its hidden inner side has the visible corners' place on the map)
    if len(face):
        around = cKDTree(lines["ring"].line[:, (0, 2)]).query(np.stack([c.x[face], c.z[face]], 1))[0]          # (as one sees it from behind)
        c.lay(soft(0.035 - around), TEAL, face, **METAL)
    c.lay(1.0, TEAL, c.lip(), **METAL)
    c.lay(1.0, PETROL, c.on("mirror", "banner"), **DEEP)
    # round the brakes' two ducts in the nose the rings would break up on the recess: it is black
    u, v = np.abs(np.abs(c.x) - 0.864) - 0.030, np.abs(c.z - 0.334) - 0.080
    edge = np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0) - 0.012
    c.lay(soft(-edge) * c.on("nose") * (c.y < -1.85), BLACK, **SATIN)


def marks(c):
    vinyl = dict(coat=1.0, rough=0.30, metal=0.0)
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**vinyl, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**vinyl, **kw})
    behind = lambda a, x, z=None, **kw: c.behind(a, x, z, **{**vinyl, **kw})
    dark, light = (BLACK, TEAL), (WHITE, AQUA)
    # numbers and plates
    flank(plate(226, "5", DRIVERS, PETROL, WHITE, TEAL, WHITE, AQUA, face="wide", stretch=0.96), 0.050, 0.663)
    above(number(250, BLACK), 0, -0.99)
    c.on_roof(number(340, BLACK, TEAL), **vinyl)
    # the title on the door, the banner and the end plates
    flank(wordmark(84, BLACK), 0.075, 0.345)
    above(wordmark(52, WHITE), 0, -0.040, only=("banner",))
    above(number(52, AQUA), 0.430, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 16, WHITE, "wide"), -0.430, -0.045, only=("banner",))
    # from behind: the title on both sides of the wing and small on the lip, and on the tail's white corners the tyres and the data
    behind(wordmark(60, BLACK), 0, only=("wing_top",))
    behind(wordmark(112, BLACK), 0, only=("wing_under",), **SATIN)
    behind(text("LIBRECORSA.ORG", 13, WHITE, "wide", spread=0.10), 0, only=("lip",))
    behind(wordmark(21, WHITE), 0, 0.8175)
    behind(text("LC-GT3", 15, WHITE, "wide", spread=0.16), 0, 0.529)
    behind(art(T.tarvane(15), dark), 0.724, 0.531)
    behind(art(T.brevorn(15), dark), -0.735, 0.533)
    flank(text("  ".join(DRIVERS), 19, BLACK, "petch", spread=0.05), 0.355, 1.138, flat=False, only=("roof",), least=0.25)
    # the partners: on the white between the two waves, one column ahead of the door and one behind it, the tyres over all four wheels
    flank(art(tessevar(34), dark), -0.665, 0.722, only=("wing",))
    flank(art(marrowick(24), dark), -0.665, 0.656, only=("wing",))
    flank(art(T.nykvek(24), dark), -0.665, 0.578, only=("wing",))
    flank(art(T.tarvane(36), dark), -1.300, 0.746, only=("wing",))
    flank(art(T.tarvane(34), dark), 0.900, 0.832, only=("quarter",))
    flank(art(T.brevorn(34), dark), 0.850, 0.765, only=("quarter",))
    flank(art(T.skorvek(24), dark), 0.850, 0.706, only=("quarter",))
    # the small print (the marshals' signs belong to the car: hardware.py)
    flank(note(("AIR JACKS 95 BAR", "TYRES MIN 1.35 BAR"), 8, GREY), 0.900, 0.300, only=("quarter",))
    flank(note(("LIFT HERE",), 8, GREY), 0.500, 0.240, only=("door",))
    flank(wedge(26, TEAL), 0.500, 0.262, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, BLACK, 0, TEAL), 0.0, 0.205, only=("roof",))
    above(note(("RACE FUEL ONLY",), 10, BLACK), 0.790, 1.165, only=("quarter",))
    for s in (1, -1):
        above(note(("NO STEP",), 10, GREY), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 005", "BUILT FOR LIBRECORSA GT"), 9, GREY), 0.0, -0.80, only=("bonnet",))


def echo(c, lines):
    shapes(c, lines)
    marks(c)
