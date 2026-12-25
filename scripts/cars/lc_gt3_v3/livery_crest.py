"""
#4 LibreCorsa Crest: three calm layers, cut by the body's own two lines. Teal lies over the crest, white fills the flank, black lies under the crease and
joins the carbon round the car's foot. The crest itself is drawn as one dark band: two fingers wide at the nose, a hand wide on the haunch,
and across the tail. The mirrors and the wing's end plates carry the same three layers small.

Finish: the teal is metallic under gloss, the dark band and the white are plain gloss, the black is satin with a gloss foot. All names are invented.
"""
import math

import numpy as np
import skia
from scipy.spatial import cKDTree

import paint_type as T
from livery_dornvek import art, arrow, text, turned
from paint_canvas import band, drawing, soft

WHITE, TEAL, PETROL, AQUA, BLACK, GRAPHITE, GREY, INK = "#f1f3f4", "#007f8c", "#00414b", "#4cc3c6", "#12161b", "#20262c", "#6d7a82", "#07252c"
METAL = dict(coat=1.0, metal=0.30, rough=0.30)
DEEP = dict(coat=1.0, metal=0.08, rough=0.28)          # petrol: hardly any flake, or bright light washes it out to teal
GLOSS = dict(coat=1.0, metal=0.0, rough=0.28)
SATIN = dict(coat=0.0, metal=0.0, rough=0.42)
DRIVERS = ("HOLLENDRY", "VASTERLIN", "PERRIMOOR")


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def number(tall, colour, text_="4"):
    return drawing([(T.words(text_, tall, "petch-i", stretch=1.10), colour)]).fine(0.001)


def wordmark(tall, colour):
    return drawing([(T.librecorsa(tall), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def emblem(tall):
    """LibreCorsa's badge in one colour (public/branding/librecorsa-mark-mono.svg): the letters are cut out of it"""
    k, cut = tall / 118, skia.PathOp.kDifference_PathOp

    def stroked(d, wide, dash=None, cap=skia.Paint.kButt_Cap):
        pen, p = T.ink("#000000", wide, cap=cap), skia.Path()
        if dash:
            pen.setPathEffect(skia.DashPathEffect.Make(dash, 0))
        pen.getFillPath(T.svg(d), p)
        return p
    c = stroked("M92.32 44.14A20 20 0 1 0 92.32 69.86", 12)
    c = skia.Op(c, stroked("M73.53 76.7A20 20 0 0 1 57.3 53.53", 12, (5.2, 4.2)), cut)
    ell = skia.Op(T.svg("M32 26H48V84H96V100H38Q32 100 32 94Z"), stroked("M92.32 44.14A20 20 0 1 0 92.32 69.86", 20), cut)
    letters = T.joined(ell, c, stroked("M101 42H112", 4.5, cap=skia.Paint.kRound_Cap), stroked("M104 51H110", 3, cap=skia.Paint.kRound_Cap))
    letters.transform(skia.Matrix.MakeAll(1, -math.tan(math.radians(12)), 13, 0, 1, 0, 0, 0, 1))
    p = skia.Op(T.svg("M28 6H110Q122 6 122 18V98L98 122H18Q6 122 6 110V28Z"), letters, cut)
    p.transform(skia.Matrix.MakeAll(k, 0, -64 * k, 0, -k, 64 * k, 0, 0, 1))
    return p


def caldrune(t):
    """Wheels: a rim with five spokes, and the name in small heavy letters"""
    ring, hole, sign = skia.Path(), skia.Path(), skia.Path()
    ring.addCircle(0, 0, 0.62 * t)
    hole.addCircle(0, 0, 0.47 * t)
    sign = skia.Op(ring, hole, skia.PathOp.kDifference_PathOp)
    for i in range(5):
        a = math.radians(90 + 72 * i)
        spoke = T.polygon([(-0.105 * t, 0), (0.105 * t, 0), (0.065 * t, 0.52 * t), (-0.065 * t, 0.52 * t)])
        spoke.transform(skia.Matrix.RotateDeg(math.degrees(a) - 90))
        sign = skia.Op(sign, spoke, skia.PathOp.kUnion_PathOp)
    return T.beside([(sign, 1)], T.words("caldrune", 0.98 * t, "black", spread=-0.01), 0.26 * t)


def undrell(t):
    """Dampers: three coils between two seats, and the name in letters that lean"""
    coil = [(T.polygon([(-0.40 * t, -0.33 * t + 0.27 * i * t), (0.40 * t, -0.21 * t + 0.27 * i * t), (0.40 * t, -0.07 * t + 0.27 * i * t), (-0.40 * t, -0.19 * t + 0.27 * i * t)]), 1) for i in range(3)]
    seats = [(T.rounded(0, y * t, 0.92 * t, 0.12 * t, 0), 0) for y in (-0.48, 0.58)]
    return T.beside(seats + coil, T.words("UNDRELL", t, "petch-i", stretch=1.08, spread=0.03), 0.26 * t)


def plate(tall, no, drivers, paper, figures, tag, on_tag, line, face="petch-i", stretch=1.0, frame=None):
    """The door's panel, the same on every car of the series: the number, class and series over it, the drivers under it. `paper`: its ground; `frame`: a line round it, where the ground is the car's own colour"""
    w, h = 1.56 * tall, 1.02 * tall
    items = [(T.rounded(0, 0, w, h, 0.05 * tall), frame), (T.rounded(0, 0, w - 0.026 * tall, h - 0.026 * tall, 0.037 * tall), paper)] if frame else [(T.rounded(0, 0, w, h, 0.05 * tall), paper)]
    items += [(T.moved(T.words(no, 0.60 * tall, face, stretch=stretch), 0, 0.035 * tall), figures)]
    items += [(T.polygon([(-w / 2 + 0.05 * tall, h / 2), (-0.02 * tall, h / 2), (-0.07 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.05 * tall)]), tag)]
    items += [(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, h / 2 - 0.0635 * tall), on_tag), (T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, h / 2 - 0.0635 * tall), on_tag),
              (T.moved(T.words("LIBRECORSA GT", 0.048 * tall, "wide", side=-1), w / 2 - 0.05 * tall, h / 2 - 0.0635 * tall), figures)]
    items += [(T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.006 * tall, 0), line)]
    for side, x, d in zip((1, 0, -1), (-w / 2 + 0.05 * tall, 0.0, w / 2 - 0.05 * tall), drivers):
        items.append((T.moved(T.words(d, 0.054 * tall, "petch", spread=0.02, side=side), x, -h / 2 + 0.072 * tall), figures))
    return drawing(items, 0.00025).fine(0.001)


def note(lines, tall, colour, sign=None, mark=None):
    """Small print, one line under the other, with an arrow (degrees) in the colour `mark` to its right"""
    items, w = [], 0
    for i, s in enumerate(lines):
        p = T.words(s, tall, "petch-6", spread=0.07, side=1)
        w = max(w, T.size(p)[0])
        items.append((T.moved(p, 0, (len(lines) / 2 - 0.5 - i) * 1.65 * tall), colour))
    if sign is not None:
        k = max(1.65 * tall * len(lines), 1.8 * tall)
        items.append((T.moved(turned(arrow(k), sign), w + 0.75 * k, 0), mark or colour))
        w += 1.3 * k
    return drawing([(T.moved(p, -w / 2), q) for p, q in items], 0.00025).fine(0.001)


def wedge(tall, colour):
    """Where the crew's jack goes: a triangle that points up"""
    return drawing([(T.polygon([(-0.55 * tall, -0.45 * tall), (0.55 * tall, -0.45 * tall), (0, 0.5 * tall)]), colour)], 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def inside(q, crest, over, wide, r=0.085):
    """How far inside the dark band's inner edge each place lies: the band follows the crest `wide` metres in, and turns with radius r at the tail's corners"""
    across = np.abs(np.gradient(crest[:, 0])) > np.abs(np.gradient(crest[:, 1]))
    out = over - wide
    near = np.nonzero((q[:, 1] > 1.75) & (over > 0) & (over < 0.4))[0]
    if len(near):
        a, b = (wide[near] + r - cKDTree(crest[k & (crest[:, 1] > 1.2)]).query(q[near])[0] for k in (~across, across))       # past the corner's middle, from the flank and from the tail
        turn = (a > 0) & (b > 0)
        out[near] = np.where(turn, r - np.hypot(a, b), out[near])
    return out


def shapes(c, lines):
    q = np.stack([np.abs(c.x), c.y, c.z], 1)
    over, _s = lines["crest"](q)
    under, _s = lines["crease"](q, 0.6)
    c.lay(1.0, WHITE, **GLOSS)
    # over the crest: teal, and along the crest the petrol band that grows towards the tail. The edge itself stays white, so its highlight is the car's own
    top = ~c.on("plate", "mirror", "banner")
    wide = np.interp(c.y, [-2.2, -1.2, 0.0, 0.6, 1.2, 1.7, 2.2], [0.020, 0.026, 0.027, 0.040, 0.074, 0.104, 0.118])
    c.lay(soft(over - 0.008) * top, INK, **DEEP)
    c.lay(soft(inside(q, lines["crest"].line, over, wide + 0.008)) * top, TEAL, **METAL)
    # under the crease: satin black down to the sill, with a gloss foot along it
    flank = c.on("door", "cheek")
    c.lay(soft(-under - 0.002) * flank, BLACK, **SATIN)
    c.lay(soft(0.274 + 0.022 * c.y - c.z) * c.on("door"), GRAPHITE, coat=1.0, rough=0.24, metal=0.2)
    # the layers run on across the back: the wing is teal like the roof, the bumper's face white from flank to flank, and the carbon below it the black
    c.lay(1.0, TEAL, c.on("wing_top"), **METAL)
    c.lay(1.0, TEAL, c.on("wing_under"), **SATIN)                        # (in gloss it would only show the road)
    c.lay(1.0, WHITE, c.lip(), **GLOSS)
    c.lay(1.0, WHITE, c.on("tail"), **GLOSS)
    # the three layers again, small: mirrors and end plates
    c.lay(1.0, WHITE, c.on("mirror", "plate"), **GLOSS)
    c.lay(soft(c.z - 0.952) * c.on("mirror"), TEAL, **METAL)
    lean = c.z - 0.103 * (c.y - 2.18)                                     # the plate's top edge climbs a little; its layers climb with it
    c.lay(soft(lean - 1.112) * c.on("plate"), TEAL, **METAL)
    c.lay(soft(1.020 - lean) * c.on("plate"), BLACK, **SATIN)


def marks(c):
    vinyl = dict(coat=1.0, rough=0.30, metal=0.0)
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**vinyl, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**vinyl, **kw})
    behind = lambda a, x, z=None, **kw: c.behind(a, x, z, **{**vinyl, **kw})
    dark, light = (BLACK, TEAL), (WHITE, AQUA)
    # numbers and plates
    flank(plate(226, "4", DRIVERS, BLACK, WHITE, TEAL, WHITE, GREY, stretch=1.10), 0.050, 0.663)
    above(number(290, WHITE), 0, -0.99)
    c.on_roof(number(420, WHITE), **vinyl)
    # the title, where the black gives it room, on the banner and on the end plates
    flank(wordmark(84, WHITE), 0.075, 0.358)
    above(wordmark(52, PETROL), 0, -0.040, only=("banner",))
    above(number(54, TEAL), 0.430, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 16, PETROL, "wide"), -0.430, -0.045, only=("banner",))
    flank(wordmark(21, PETROL), 2.165, 1.064, only=("plate",))
    # from behind: the title on both sides of the wing, small on the lip; round the lamp the tyres and the wheels
    behind(wordmark(60, WHITE), 0, only=("wing_top",))
    behind(wordmark(112, WHITE), 0, only=("wing_under",), **SATIN)
    behind(text("LIBRECORSA.ORG", 13, PETROL, "wide", spread=0.10), 0, only=("lip",))
    behind(wordmark(21, PETROL), 0, 0.8175)
    behind(text("LC-GT3", 15, PETROL, "wide", spread=0.16), 0, 0.529)
    behind(art(T.tarvane(22), dark), 0.690, 0.545)
    behind(art(caldrune(20), dark), -0.700, 0.545)
    flank(text("  ".join(DRIVERS), 19, WHITE, "petch", spread=0.05), 0.355, 1.138, flat=False, only=("roof",), least=0.25)
    above(drawing([(emblem(96), WHITE)], 0.00025).fine(0.001), 0, -1.965, only=("bonnet",))
    above(art(T.sorvane(22), light), 0.285, -1.905, only=("bonnet",))
    above(art(T.brevorn(24), light), -0.285, -1.905, only=("bonnet",))
    # the partners: one large along the haunch, the others in two short columns, the tyres at all four corners
    flank(art(caldrune(58), (BLACK, BLACK)), 1.235, 0.838, only=("quarter",), coat=0.0, rough=0.60)          # (dull, so that no reflection on the haunch takes it away)
    flank(art(undrell(32), dark), -0.605, 0.705, only=("wing",))
    flank(art(T.mordane(32), dark), -0.605, 0.638, only=("wing",))
    flank(art(T.solvrik(32), dark), -0.605, 0.571, only=("wing",))
    flank(art(T.tarvane(36), dark), -1.300, 0.746, only=("wing",))
    flank(art(T.koldbrik(28), dark), 1.895, 0.745, only=("quarter",))
    flank(art(T.keldrix(26), dark), 1.895, 0.685, only=("quarter",))
    flank(art(T.tarvane(32), dark), 1.895, 0.546, only=("quarter",))
    for s in (1, -1):
        c.ahead(art(T.tarvane(24), dark), 0.690 * s, 0.350, **vinyl)
    # the small print (the marshals' signs belong to the car: hardware.py)
    flank(note(("AIR JACKS 95 BAR", "TYRES MIN 1.35 BAR"), 8, GREY), 0.900, 0.300, only=("quarter",))
    flank(note(("LIFT HERE",), 8, GREY), 0.500, 0.240, only=("door",))
    flank(wedge(26, AQUA), 0.500, 0.262, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, WHITE, 0, AQUA), 0.0, 0.205, only=("roof",))
    above(note(("RACE FUEL ONLY",), 10, WHITE), 0.790, 1.165, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, WHITE), 0.44 * s, -1.975, only=("bonnet",))
        above(note(("NO STEP",), 10, WHITE), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 004", "BUILT FOR LIBRECORSA GT"), 9, WHITE), 0.0, -0.80, only=("bonnet",))


def crest(c, lines):
    shapes(c, lines)
    marks(c)
