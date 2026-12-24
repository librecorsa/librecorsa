"""
#24, the owner's own car, in two versions to choose from. The idea of both is his logo, the A: a letter with 2:1 slopes, a triangular hole, a bar, and one
notch at the top of its left foot. The car is drawn round it, and the real logo stands once on each side and once on the bonnet.

  alp_dark    the letter lies over the car's back, read from behind and from above: the roof is its tip, the rear window its hole, the deck its bar, and its
              feet run out over the haunches. Near-black with green in it, everything else quiet
  alp_green   a green car, and the letter stands on each side, 1.7 m tall and black: it grows out of the sill, joins the glass and the roof above, and its bar
              carries the number
"""
import numpy as np
import skia

import paint_lines
import paint_type as T
from livery_dornvek import arrow, art, turned
from paint_canvas import band, drawing, soft

NUMBER = "24"                      # the start number, everywhere on both cars
NAME = "ALP YALAY"
VOID, GREEN, PALE, CHALK, DEEP = "#0a0e0c", "#2ecc71", "#95d5b2", "#f0f0ec", "#2a7f41"
GLOSS = dict(coat=1.0, rough=0.26, metal=0.0)
SATIN = dict(coat=0.0, rough=0.42, metal=0.6)          # (part metal: its reflections then take on the black's green, and it stays black in bright light)
NIGHT = "#0d1712"                  # the black of the large fields: the site's near-black, with enough green to be seen in the sun
VINYL = dict(coat=1.0, rough=0.30, metal=0.0)
MATT = dict(coat=0.0, rough=0.85, metal=0.6)


def film(colour):
    """What a mark is cut from: the black ones are matt, or the sky's reflection would turn them grey, most of all on the roof and the deck, seen from behind"""
    return MATT if colour == NIGHT else VINYL


# ---------------------------------------------------------------------------------------------------------------------
# The logo. Its edges were fitted to the picture; one tall, its foot at 0, its middle at x 0
# ---------------------------------------------------------------------------------------------------------------------
STROKE = 0.6770                    # where the feet's inner edges would meet
HOLE, BAR = (0.6779, 0.3665), 0.2311          # the hole's tip and floor, and the bar's lower edge
NOTCH = ((-0.3351, 0.2311), (-0.2527, 0.1716))
OUTLINE = [(0, 1), (0.5, 0), (STROKE / 2, 0), ((STROKE - BAR) / 2, BAR), *NOTCH, (-STROKE / 2, 0), (-0.5, 0)]
WINDOW = [(0, HOLE[0]), ((HOLE[0] - HOLE[1]) / 2, HOLE[1]), ((HOLE[1] - HOLE[0]) / 2, HOLE[1])]


def logo_path(tall):
    """The logo's outline `tall` mm high, its middle at 0"""
    p = skia.Path()
    for loop in (OUTLINE, WINDOW):
        p.moveTo(*(tall * k for k in (loop[0][0], loop[0][1] - 0.5)))
        for x, y in loop[1:]:
            p.lineTo(tall * x, tall * (y - 0.5))
        p.close()
    p.setFillType(skia.PathFillType.kEvenOdd)
    return p


def logo(tall, colour):
    return drawing([(logo_path(tall), colour)], 0.0004).fine(0.001)


def letter(u, v, tall):
    """How far inside the logo's outline a place lies (metres, below 0 outside), for the letter at the car's own size: u from its middle to the right as it is read, v up from its
    foot, `tall` metres high"""
    u, v, k = u / tall, v / tall, 2 / 5 ** 0.5
    slope = lambda tip: (0.5 * (tip - v) - np.abs(u)) * k
    hole = np.minimum(slope(HOLE[0]), v - HOLE[1])
    (a, b), (c, d) = NOTCH
    n = np.array([b - d, c - a]) / np.hypot(b - d, c - a)
    notch = np.minimum(np.minimum(BAR - v, (u - a) * n[0] + (v - b) * n[1]), -u - 0.2)
    below = np.maximum(np.minimum(slope(STROKE), BAR - v), notch)
    return np.minimum(np.minimum(slope(1.0), v), -np.maximum(hole, below)) * tall


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def cut(points):
    return T.polygon(points)


def stroke(points, w=0.20):
    """A bent line as wide as a figure's stroke"""
    out = skia.Path()
    pen = T.ink("#000000", w)
    pen.setStrokeMiter(4)
    pen.getFillPath(T.polygon(points, close=points[0] == points[-1]), out)
    return out


def figure(k):
    """The car's own figures, one tall: corners cut at the letter's slope, and a 4 that is half of the A"""
    l, r, b, m, t, x, y = 0.10, 0.52, 0.10, 0.51, 0.90, 0.09, 0.18
    sixth = [(r - x, t), (l + x, t), (l, t - y), (l, b + y), (l + x, b), (r - x, b), (r, b + y), (r, m - 0.09), (r - 0.045, m), (l, m)]
    parts = {"0": [stroke([(l, b + y), (l, t - y), (l + x, t), (r - x, t), (r, t - y), (r, b + y), (r - x, b), (l + x, b), (l, b + y)])],
             "1": [cut([(0.20, 1), (0.42, 1), (0.42, 0), (0.22, 0), (0.22, 0.75), (0.02, 0.65), (0.02, 0.87)])],
             "2": [stroke([(l, 0.66), (l, t - y), (l + x, t), (r - x, t), (r, t - y), (r, 0.56), (l, 0.245), (l, b), (0.62, b)])],
             "3": [stroke([(l, t), (r - x, t), (r, t - y), (r, m + 0.09), (r - 0.045, m), (r, m - 0.09), (r, b + y), (r - x, b), (0, b)]), stroke([(0.18, m), (r - 0.045, m)])],
             "4": [cut([(0.36, 1), (0.62, 1), (0.62, 0.37), (0.71, 0.37), (0.71, 0.17), (0.62, 0.17), (0.62, 0), (0.41, 0), (0.41, 0.17), (0, 0.17), (0, 0.28)])],
             "5": [stroke([(0.60, t), (l, t), (l, 0.57), (r - x, 0.57), (r, 0.57 - y), (r, b + y), (r - x, b), (0, b)])],
             "6": [stroke(sixth)], "9": [turned(stroke(sixth), 180)],
             "7": [stroke([(0, t), (r + 0.02, t), (r + 0.02, 0.80), (0.11, -0.10)])],
             "8": [stroke([(l + x, t), (r - x, t), (r, t - y), (r, m + 0.09), (r - 0.045, m), (l + 0.045, m), (l, m + 0.09), (l, t - y), (l + x, t)]),
                   stroke([(l + x, b), (r - x, b), (r, b + y), (r, m - 0.09), (r - 0.045, m), (l + 0.045, m), (l, m - 0.09), (l, b + y), (l + x, b)])]}[k]
    p = skia.Path()
    for q in parts:
        p = skia.Op(p, q, skia.PathOp.kUnion_PathOp)
    if k == "4":
        p = skia.Op(p, cut([(0.255, 0.37), (0.41, 0.37), (0.41, 0.68)]), skia.PathOp.kDifference_PathOp)
    q = p.computeTightBounds()
    # clipped to its height, so slanted ends stop level
    p.offset(-q.left(), -q.centerY())
    return skia.Op(p, T.rounded(q.width() / 2, 0, q.width() + 1, 1.0, 0), skia.PathOp.kIntersect_PathOp)


def figures(tall, text=None):
    """The start number's outline, `tall` mm high, its middle at 0"""
    out, x = skia.Path(), 0.0
    text = text or NUMBER
    for k, after in zip(text, text[1:] + " "):
        p = figure(k)
        out.addPath(p, x, 0)
        x += p.computeTightBounds().width() + (0.045 if after == "4" else 0.095)          # (a 4's slope leaves room before it)
    b = out.computeTightBounds()
    out.transform(skia.Matrix.MakeAll(tall, 0, -tall * b.centerX(), 0, tall, 0, 0, 0, 1))
    return out


def number(tall, colour):
    return drawing([(figures(tall), colour)]).fine(0.001)


def name(tall, colour, stretch=1.08):
    """The driver's name, the title of this car"""
    return drawing([(T.words(NAME, tall, "black", stretch=stretch, spread=0.03), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def on_wing(c, colour):
    """His name on both sides of the rear wing. On top it is narrow, to stand between the wing's two holders, and as far ahead as the lip leaves it in sight"""
    c.behind(name(88, colour, 0.90), 0, y=2.088, only=("wing_top",), **VINYL)
    c.behind(name(94, colour, 1.20), 0, y=2.260, only=("wing_under",), **VINYL)


def words(s, tall, colour, face="petch", **kw):
    return drawing([(T.words(s, tall, face, **kw), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def panel(colour, tall=226):
    """The ground of the door's panel"""
    return drawing([(T.rounded(0, 0, 1.56 * tall, 1.02 * tall, 0.0), colour)]).fine(0.001)


def plate(line, tab=GREEN, tall=226):
    """What stands on the door's panel, as large as on every car and with the same things on it: class and series over the number, the driver under it"""
    w, h = 1.56 * tall, 1.02 * tall
    items = [(T.moved(figures(0.60 * tall), 0, 0.035 * tall), CHALK)]
    items += [(T.polygon([(-w / 2, h / 2), (-0.02 * tall, h / 2), (-0.0825 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall)]), tab)]
    items += [(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, h / 2 - 0.0635 * tall), VOID), (T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, h / 2 - 0.0635 * tall), VOID),
              (T.moved(T.words("LIBRECORSA GT", 0.046 * tall, "wide"), w / 2 - 0.355 * tall, h / 2 - 0.0635 * tall), CHALK)]
    items += [(T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.006 * tall, 0), line), (T.moved(T.words(NAME, 0.062 * tall, "petch", spread=0.10), 0, -h / 2 + 0.072 * tall), CHALK)]
    return drawing(items, 0.00025).fine(0.001)


def note(lines, tall, colour, sign=None, tint=GREEN):
    """Small print of a few lines, one under the other, with an arrow (degrees) to its right"""
    items, w = [], 0
    for i, s in enumerate(lines):
        p = T.words(s, tall, "petch-6", spread=0.07, side=1)
        w = max(w, T.size(p)[0])
        items.append((T.moved(p, 0, (len(lines) / 2 - 0.5 - i) * 1.65 * tall), colour))
    if sign is not None:
        k = max(1.65 * tall * len(lines), 1.8 * tall)
        items.append((T.moved(turned(arrow(k), sign), w + 0.75 * k, 0), tint))
        w += 1.3 * k
    return drawing([(T.moved(p, -w / 2), q) for p, q in items], 0.00025).fine(0.001)


def small_print(c, side, behind, top, roof, tint):
    """What every entry says in small letters: colours for the flanks (and `behind` the door), for what faces up, and for the roof"""
    c.flank(note(("MIN 1.35 BAR COLD", "95 BAR AIR JACKS"), 8, behind), 0.880, 0.300, only=("quarter",), **film(behind))
    c.flank(note(("LIFT HERE",), 8, side), 0.500, 0.240, only=("door",), **film(side))
    c.flank(drawing([(T.polygon([(-14, -12), (14, -12), (0, 13)]), tint)], 0.00025).fine(0.001), 0.500, 0.262, only=("door",), **VINYL)
    c.above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, roof, 0, roof), 0.0, 0.265, only=("roof", "hatch"), **film(roof))
    c.above(note(("RACE FUEL ONLY",), 10, NIGHT), 0.79, 1.398, only=("quarter",), **film(NIGHT))
    for s in (1, -1):
        c.above(note(("PRESS TO RELEASE",), 7, top), 0.44 * s, -1.975, only=("bonnet",), **film(top))
        c.above(note(("NO STEP",), 10, top), 0.84 * s, -0.98, only=("wing",), **film(top))
    c.above(note(("LC-GT3  CHASSIS 024", "BUILT FOR LIBRECORSA GT"), 9, top), 0.0, -0.80, only=("bonnet",), **film(top))


# ---------------------------------------------------------------------------------------------------------------------
# The dark one
# ---------------------------------------------------------------------------------------------------------------------
TIP, TALL = -0.45, 3.236           # the letter seen from above: its tip lies over the windscreen, and it is as tall as puts its bar on the deck, from the window's foot to the wing


def across(c, lines):
    """How far each place lies from the car's middle along the skin: as seen from above on top, and on down the flank from the crest"""
    over, _s = lines["crest"](np.stack([np.abs(c.x), c.y, c.z], 1))
    line = paint_lines.crest()
    line = line[line[:, 0] > 0.80]
    line = line[np.argsort(line[:, 1])]
    crest = np.interp(c.y, line[:, 1], line[:, 0])
    k = np.clip((over - 0.02) / 0.14, 0, 1)
    k = k * k * (3 - 2 * k)
    return np.where(c.on("roof", "hatch", "banner"), np.abs(c.x), np.where(over < 0, crest - over, (1 - k) * (crest - over) + k * np.abs(c.x)))


def dark(c, lines):
    u = across(c, lines)
    # near-black, its shine divided by the body's own lines: gloss on the flanks from the crest down to the crease, satin on top, where the sun would blind the driver, and under the crease
    c.lay(1.0, NIGHT, **SATIN)
    q = np.stack([np.abs(c.x), c.y, c.z], 1)
    over, under = lines["crest"](q)[0], lines["crease"](q, 0.6)[0]
    c.lay(soft(-over) * soft(under) * c.on("wing", "door", "cheek", "quarter"), NIGHT, coat=1.0, rough=0.30, metal=0.6)
    # the letter over the car's back
    down = np.where(c.N[:, 1] > 0.5, np.clip(0.90 - c.z, 0, 1), 0.0)            # (on what faces the rear, on down)
    d = (0.5 * (c.y + down - TIP) - u) * 2 / 5 ** 0.5
    back = c.on("roof", "hatch", "banner", "deck", "quarter", "door")
    c.lay(soft(d + 0.030) * back, NIGHT, **SATIN)
    c.lay(band(-d, 0.013, 0.021) * back, PALE, **GLOSS)
    c.lay(soft(d) * back, GREEN, **GLOSS)
    # its other two feet, at the nose's corners
    d = (np.abs(c.x) - 0.665 - 0.5 * (0.50 - c.z)) * 2 / 5 ** 0.5
    c.lay(band(-d, 0.013, 0.021) * c.on("nose"), PALE, **GLOSS)
    c.lay(soft(d) * c.on("nose"), GREEN, **GLOSS)
    c.lay(1.0, GREEN, c.on("mirror", "plate", "tail"), **GLOSS)
    # the rear wing, seen from above, closes the letter: its feet, the opening between them, and the notch in the left one
    d = letter(-c.x, TALL - (c.y - TIP), TALL)
    c.lay(1.0, NIGHT, c.on("wing_top", "wing_under"), **SATIN)
    c.lay(band(-d, 0.013, 0.021) * c.on("wing_top"), PALE, **GLOSS)
    c.lay(soft(d) * c.on("wing_top"), GREEN, **GLOSS)
    c.lay(1.0, GREEN, c.lip(), **GLOSS)
    dark_marks(c)


def dark_marks(c):
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**VINYL, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**VINYL, **kw})
    two = (CHALK, GREEN)
    flank(panel(NIGHT), 0.050, 0.663, **SATIN)
    flank(plate(DEEP), 0.050, 0.663)
    above(number(280, CHALK), 0, -0.99)
    c.on_roof(number(400, NIGHT), **MATT)
    # the logo, once on each side and once on the bonnet, and the name
    flank(logo(235, GREEN), 0.945, 0.760, only=("quarter",))
    above(logo(255, GREEN), 0, -1.985, only=("bonnet",))
    flank(name(96, CHALK), 0.060, 0.345)
    above(number(64, NIGHT), 0, -0.040, only=("banner",), **MATT)
    above(name(30, CHALK), 0.420, -0.045, only=("banner",))
    above(words("LIBRECORSA GT", 16, CHALK, "wide"), -0.420, -0.045, only=("banner",))
    flank(words(NAME, 20, CHALK, spread=0.10), 0.300, 1.137, flat=False, only=("roof",), least=0.25)
    flank(number(62, NIGHT), 2.202, 1.046, only=("plate",), **MATT)
    flank(name(14, NIGHT), 2.202, 0.992, only=("plate",), **MATT)
    on_wing(c, CHALK)
    # LibreCorsa, the tyres, and two partners
    above(drawing([(T.librecorsa(42), NIGHT)]).fine(0.001), 0, 2.03, behind=True, only=("deck",), **MATT)
    c.ahead(drawing([(T.librecorsa(20), CHALK)], 0.00025).fine(0.001), 0, 0.262, **VINYL)
    flank(art(T.tarvane(40), two), -1.35, 0.752, only=("wing",))
    flank(art(T.tarvane(30), two), 1.852, 0.545, only=("quarter",))
    flank(art(T.mordane(30), two), -0.70, 0.690, only=("wing",))
    flank(art(T.solvrik(30), two), -0.69, 0.560, only=("wing",))
    small_print(c, PALE, PALE, PALE, NIGHT, GREEN)


# ---------------------------------------------------------------------------------------------------------------------
# The green one
# ---------------------------------------------------------------------------------------------------------------------
STAND, HIGH, MIDDLE = 0.156, 1.70, 0.050          # the letter on the side: its foot, its height and its middle. So its bar is as high as the number's plate, and lies on it


def green(c, lines):
    c.lay(1.0, GREEN, **GLOSS)
    side = (np.abs(c.x) > 0.5) & ~c.on("plate", "mirror", "nose", "bonnet", "deck")
    behind = (c.y - MIDDLE - 0.5 * (HIGH + STAND - c.z)) * 2 / 5 ** 0.5          # how far behind the letter's rear slope
    c.lay(band(behind, -0.02, 0.110) * side, DEEP, **GLOSS)
    c.lay(soft(letter(np.sign(c.x) * (c.y - MIDDLE), c.z - STAND, HIGH)) * side, NIGHT, **SATIN)
    # the nose's corners, black below a line that climbs outwards at the notch's angle, down to the splitter
    c.lay(soft((0.722 * (np.abs(c.x) - 0.58) - (c.z - 0.23)) * 0.811) * c.on("nose"), NIGHT, **SATIN)
    c.lay(1.0, NIGHT, c.on("roof", "hatch", "banner", "plate", "wing_top", "wing_under"), **SATIN)
    c.lay(1.0, GREEN, c.lip(), **GLOSS)
    # the tail: its lower corners cut like the nose's
    c.lay(1.0, GREEN, c.on("tail"), **GLOSS)
    c.lay(soft((0.722 * (np.abs(c.x) - 0.55) - (c.z - 0.513)) * 0.811) * c.on("tail"), NIGHT, **SATIN)
    green_marks(c)


def green_marks(c):
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**VINYL, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**VINYL, **kw})
    black = (NIGHT, NIGHT)
    flank(plate(DEEP, CHALK), 0.050, 0.663)          # (its ground is the letter's bar)
    above(number(280, NIGHT), 0, -0.99, **MATT)
    c.on_roof(number(400, CHALK), **VINYL)
    flank(logo(205, NIGHT), 1.905, 0.742, only=("quarter",), **MATT)
    above(logo(255, NIGHT), 0, -1.985, only=("bonnet",), **MATT)
    flank(name(80, NIGHT), 0.050, 0.350, **MATT)
    above(name(56, GREEN), 0, -0.040, only=("banner",))
    above(number(52, CHALK), 0.420, -0.040, only=("banner",))
    above(words("LIBRECORSA GT", 16, CHALK, "wide"), -0.420, -0.045, only=("banner",))
    flank(words(NAME, 20, CHALK, spread=0.10), 0.300, 1.137, flat=False, only=("roof",), least=0.25)
    on_wing(c, GREEN)
    flank(number(62, GREEN), 2.202, 1.046, only=("plate",))
    flank(name(14, CHALK), 2.202, 0.992, only=("plate",))
    above(drawing([(T.librecorsa(42), NIGHT)]).fine(0.001), 0, 2.03, behind=True, only=("deck",), **MATT)
    c.ahead(drawing([(T.librecorsa(20), NIGHT)], 0.00025).fine(0.001), 0, 0.262, **MATT)
    flank(art(T.tarvane(40), black), -1.35, 0.752, only=("wing",), **MATT)
    flank(art(T.tarvane(32), black), 1.905, 0.545, only=("quarter",), **MATT)
    flank(art(T.mordane(28), black), -0.74, 0.690, only=("wing",), **MATT)
    flank(art(T.solvrik(28), black), -0.74, 0.560, only=("wing",), **MATT)
    small_print(c, NIGHT, CHALK, NIGHT, CHALK, CHALK)


VERSIONS = {"alp_dark": dark, "alp_green": green}
