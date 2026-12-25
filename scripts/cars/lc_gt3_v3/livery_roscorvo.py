"""
#28 Roscorvo GT: a harlequin's coat. Red and cream diamonds hang in rows on the body's two lines, one row on the crest and one on the crease. On the tail the car
is cream and the red diamonds are small; over the haunches the two are even; along the door the cream ones get smaller, and the last of them sit on the crest alone.
Where the number, the name and the partners stand, whole diamonds are left out, so the plain field has the pattern's own edge.

Red and cream are gloss. The gold, only thin edges and small pieces, is half metal: a full one turns olive in the shade. All names are invented.
"""
import math

import numpy as np
import skia

import paint_lines
import paint_type as T
from paint_canvas import band, drawing, soft

RED, INK, CREAM, GOLD = "#b00f16", "#2b0508", "#f2e8d2", "#f0b545"
GLOSS, METAL, VINYL = dict(coat=1.0, rough=0.26, metal=0.0), dict(coat=1.0, rough=0.30, metal=0.5), dict(coat=1.0, rough=0.30, metal=0.0)
DRIVERS = ("BELMORANO", "ORVANDELLI", "TASSERINI")
HANDLE = (0.505, 0.750)                                 # where the door's handle is (hardware.py)

# the diamonds: how long and how high one is (metres), and where along the car the cream ones stand (y of one of them); the red ones stand between them
LONG, HIGH, FIRST = 0.36, 0.27, 0.45
ROWS = 3.5                                              # so many heights from the crest to the car's middle
CREAMS = {-3: 0.30, -2: 0.36, -1: 0.40, 0: 0.60, 1: 0.82}   # how large the cream ones are, by columns (0 at FIRST); further back they are whole
REDS = {2: 0.80, 3: 0.58, 4: 0.40, 5: 0.40}             # and the red ones, half a column further back; further ahead they are whole
BONNET, EDGE = {-1.87: 0.58, -1.53: 0.46, -1.21: 0.35}, 0.565   # a few cream ones along the bonnet's edge (|x|), from the lamp back
# ---------------------------------------------------------------------------------------------------------------------
# The team's letters, figures and mark
# ---------------------------------------------------------------------------------------------------------------------
def pen(path, wide, join=skia.Paint.kMiter_Join):
    out = skia.Path()
    T.ink("#000000", wide, join).getFillPath(path, out)
    return skia.Simplify(out)


def box(x, y, w, h, r):
    p = skia.Path()
    p.addRoundRect(skia.Rect.MakeXYWH(x - w / 2, y - h / 2, w, h), r, r)
    return p


def both(a, b):
    return skia.Op(a, b, skia.PathOp.kUnion_PathOp)


def track(d):
    return T.svg(d, skia.Matrix.Scale(1, -1))


W = 0.215
LETTERS = {"O": (1.02, lambda: pen(box(0, 0, 0.805, 0.785, 0.36), W)),
           "C": (0.96, lambda: skia.Op(pen(box(0, 0, 0.805, 0.785, 0.36), W), T.polygon([(0.12, -0.20), (0.9, -0.20), (0.9, 0.20), (0.24, 0.20)]), skia.PathOp.kDifference_PathOp)),
           "S": (0.92, lambda: pen(track("M.42 -.3925H-.16A.196 .196 0 0 0 -.16 0H.16A.196 .196 0 0 1 .16 .3925H-.42"), W)),
           "R": (0.94, lambda: both(pen(track("M-.3525 .5V-.3925H.16A.196 .196 0 0 1 .16 0H-.3525"), W), T.polygon([(-0.06, 0.05), (0.21, 0.05), (0.50, -0.5), (0.225, -0.5)]))),
           "V": (1.00, lambda: T.polygon([(-0.53, 0.5), (-0.285, 0.5), (0, -0.17), (0.285, 0.5), (0.53, 0.5), (0.125, -0.5), (-0.125, -0.5)]))}


def roscorvo(tall, lean=0.0):
    """The team's name, its letters `tall` mm high"""
    out, x = skia.Path(), 0.0
    for k in "ROSCORVO":
        w, draw = LETTERS[k]
        p = draw()
        out = skia.Op(out, T.moved(p, x + w / 2), skia.PathOp.kUnion_PathOp)
        x += w + 0.10
    b = out.computeTightBounds()
    out.transform(skia.Matrix.MakeAll(tall, tall * lean, -tall * b.centerX(), 0, tall, 0, 0, 0, 1))
    return out


def figures(tall):
    """28, in letters of the same pen"""
    w = 0.225
    two = pen(track("M-.31 -.16V-.20A.19 .19 0 0 1 -.12 -.3875H.12A.19 .19 0 0 1 .23 -.045L-.235 .3875H.40"), w)
    two = skia.Op(two, T.rounded(0.55, 0, 1.92, 1.0, 0), skia.PathOp.kIntersect_PathOp)
    eight = both(pen(box(0, 0.200, 0.58, 0.375, 0.1875), w), pen(box(0, -0.187, 0.66, 0.401, 0.20), w))
    p = both(T.moved(two, -0.475), T.moved(eight, 0.450))
    b = p.computeTightBounds()
    p.transform(skia.Matrix.MakeAll(tall, 0.12 * tall, -tall * b.centerX(), 0, tall, 0, 0, 0, 1))
    return p


def emblem(t, way=-1):
    """The team's mark, `t` mm high: a diamond that is a bird's head, its beak in the second colour. `way` 1: it looks to the right"""
    w = 0.66 * t
    head = T.polygon([(-w, 0), (0, t / 2), (w, 0), (0, -t / 2)])
    eye = skia.Path()
    eye.addCircle(0.10 * t, 0.12 * t, 0.060 * t)
    face, beak = T.polygon([(-w, t), (0.29 * t, t), (0.29 * t, -t), (-w, -t)]), T.polygon([(0.335 * t, t), (w + t, t), (w + t, -t), (0.335 * t, -t)])
    out = [(skia.Op(skia.Op(head, face, skia.PathOp.kIntersect_PathOp), eye, skia.PathOp.kDifference_PathOp), 0), (T.moved(skia.Op(head, beak, skia.PathOp.kIntersect_PathOp), 0.02 * t), 1)]
    for p, _k in out:
        p.transform(skia.Matrix.Scale(way, 1))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# The team's partners
# ---------------------------------------------------------------------------------------------------------------------
def fornastra(t):
    """Brakes: a flame in a furnace's mouth"""
    arch = T.svg("M-.5 .5V-.02A.5 .5 0 0 1 .5 -.02V.5H.27V-.02A.27 .27 0 0 0 -.27 -.02V.5Z", skia.Matrix.MakeAll(t, 0, 0, 0, -t, 0, 0, 0, 1))
    fire = T.svg("M0 -.16C.15 .06 .18 .16 .18 .28A.18 .18 0 0 1 -.18 .28C-.18 .16 -.15 .06 0 -.16Z", skia.Matrix.MakeAll(t, 0, 0, 0, -t, -0.04 * t, 0, 0, 1))
    return T.beside([(arch, 0), (fire, 1)], T.words("FORNASTRA", 0.86 * t, "petch", spread=0.05), 0.26 * t)


def carmolino(t):
    """Espresso: a cup from above, with its handle"""
    p = pen(box(0, 0, 0.78 * t, 0.78 * t, 0.39 * t), 0.17 * t)
    q = skia.Path()
    q.addCircle(0, 0, 0.21 * t)
    ear = T.rounded(0.60 * t, 0, 0.30 * t, 0.20 * t, 0.05 * t)
    return T.beside([(p, 0), (ear, 0), (q, 1)], T.words("carmolino", 1.10 * t, "bold", spread=-0.01), 0.24 * t)


# ---------------------------------------------------------------------------------------------------------------------
# Drawings
# ---------------------------------------------------------------------------------------------------------------------
def art(mark, colours, texel=0.0005):
    return drawing([(p, colours[min(k, len(colours) - 1)]) for p, k in mark], texel).fine(0.001)


def one(path, colour, texel=0.0005):
    return drawing([(path, colour)], texel).fine(0.001)


def text(s, tall, colour, face="petch", **kw):
    return one(T.words(s, tall, face, **kw), colour, 0.00025 if tall < 24 else 0.0005)


def plate(tall):
    """The door's panel, with what every car of the series has on it: class, series, number, drivers. The gold comes separately, since it is metal, and so do the letters on it"""
    w, h = 1.56 * tall, 1.02 * tall
    line = h / 2 - 0.0635 * tall
    items = [(T.rounded(0, 0, w, h, 0.05 * tall), INK), (T.moved(figures(0.60 * tall), 0, 0.035 * tall), CREAM), (T.moved(T.words("LIBRECORSA GT", 0.050 * tall, "wide"), w / 2 - 0.34 * tall, line), CREAM)]
    names = [T.words(d, 0.052 * tall, "petch", stretch=0.94, spread=0.02) for d in DRIVERS]
    wide = [T.size(p)[0] for p in names]
    room, x = (w - 0.13 * tall - sum(wide)) / 2, -w / 2 + 0.065 * tall
    for p, k in zip(names, wide):
        items.append((T.moved(p, x + k / 2, -h / 2 + 0.072 * tall), CREAM))
        x += k + room
    tab = T.polygon([(-w / 2 + 0.05 * tall, h / 2), (-0.02 * tall, h / 2), (-0.07 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.05 * tall)])
    letters = T.joined(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, line), T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, line))
    gold = T.joined(tab, T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.012 * tall, 0))
    return drawing(items, 0.00025).fine(0.001), one(gold, GOLD, 0.00025), one(letters, INK, 0.00025)


def note(lines, tall, colour, sign=None, spot=None):
    """Small print of a few lines, with an arrow (degrees, 0 is up) in the colour `spot` to its right"""
    items, w = [], 0
    for i, s in enumerate(lines):
        p = T.words(s, tall, "petch-6", spread=0.07, side=1)
        w = max(w, T.size(p)[0])
        items.append((T.moved(p, 0, (len(lines) / 2 - 0.5 - i) * 1.65 * tall), colour))
    if sign is not None:
        k = max(1.65 * tall * len(lines), 1.8 * tall)
        a = T.polygon([(x * k, y * k) for x, y in ((-0.17, -0.5), (0.17, -0.5), (0.17, 0.02), (0.42, 0.02), (0, 0.5), (-0.42, 0.02), (-0.17, 0.02))])
        a.transform(skia.Matrix.RotateDeg(sign))
        items.append((T.moved(a, w + 0.75 * k, 0), spot or colour))
        w += 1.3 * k
    return drawing([(T.moved(p, -w / 2), q) for p, q in items], 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
_lines = {}


def crest_at(y):
    """Where the crest runs along the car's side: how far out (|x|) and how high (z), for each y, and how far under it the crease lies; past the tail's corner and
    past the crease's ends it goes straight on"""
    if not _lines:
        p = paint_lines.crest()
        p = p[(p[:, 1] < 2.02) & (np.arange(len(p)) < len(p) // 2)]
        p = p[np.argmax(p[:, 0] > 0.9):]
        k = paint_lines.crease(-0.45, 0.94)
        at = np.stack([np.interp(k[:, 1], p[:, 1], p[:, i]) for i in (0, 2)], 1)
        deep = np.hypot(at[:, 0] - k[:, 0], at[:, 1] - k[:, 2])
        _lines.update(y=p[:, 1], x=p[:, 0], z=p[:, 2], ky=np.append(k[:, 1], 1.55), deep=np.append(deep, HIGH))
    return tuple(np.interp(y, _lines[a], _lines[b]) for a, b in (("y", "x"), ("y", "z"), ("ky", "deep")))


def on_cloth(c, lines):
    """Each place on the cloth: along the car, and across it from the crest, up over the car or (below 0) down the flank, where the crease lies at -HIGH"""
    over, _s = lines["crest"](np.stack([np.abs(c.x), c.y, c.z], 1))
    out, _high, deep = crest_at(c.y)
    flat = (1 - np.abs(c.x) / out) * ROWS * HIGH
    k = np.maximum(np.clip((over - 0.04) / 0.22, 0, 1), np.clip((c.y - 1.5) / 0.3, 0, 1))
    return c.y, np.where(over >= 0, over + (flat - over) * k, over * HIGH / deep)


def left_out():
    """The fields without diamonds, on the flank: (from y, to y, from z, to z)"""
    return [(-0.19, 0.29, 0.52, 0.80), (-0.40, 0.52, 0.27, 0.42), (1.68, 2.30, 0.36, 0.83)]


def touches(u, v, size):
    """Whether a diamond reaches into one of those fields"""
    for y0, y1, z0, z1 in left_out():
        y, z = np.meshgrid(np.linspace(y0, y1, 25), np.linspace(z0, z1, 15))
        _out, high, deep = crest_at(y)
        if ((np.abs(y - u) / (LONG / 2) + np.abs((z - high) * HIGH / deep - v) / (HIGH / 2)) < size).any():
            return True
    return False


def cream(i, j):
    """How large the cream diamond in column i, row j is (1: its neighbours touch it)"""
    s = CREAMS.get(i, 1.0 if i > 1 else 0.0)
    if (i, j) == (0, 1):
        return 0.0                                                         # (the drivers' names stand there, on the roof's edge)
    if i < 0 and j != 0 or (i, j) == (2, -2):
        return 0.0                                                         # (the last ones towards the front hang on the crest alone; of the other the wheel leaves only a crumb)
    if j > 0 and i < 4:                                                    # (up the rear pillar they get smaller, the roof stays red)
        s = min(s, {1: 0.72 if i < 3 else 1.0}.get(j, 0.0 if i < 3 else 1.0))
    if (i, j) == (0, 0):
        s = 0.42                                                           # (clear of the door's handle)
    return 0.0 if s < 1 and touches(FIRST + i * LONG, j * HIGH, s) else s


def red(i, j):
    """How large the red diamond is that stands half a step behind and above cream (i, j)"""
    if min(cream(i + a, j + b) for a in (0, 1) for b in (0, 1)) < 1:
        return 1.0
    s = REDS.get(i, 1.0)
    return 0.0 if touches(FIRST + (i + 0.5) * LONG, (j + 0.5) * HIGH, s) else s


def cloth(c, lines):
    u, v = on_cloth(c, lines)
    skin = c.on("wing", "door", "cheek", "quarter", "deck", "roof")
    k = 1 / math.hypot(2 / LONG, 2 / HIGH)
    a, b = (u - FIRST) / LONG, v / HIGH
    i, j = np.round(a), np.round(b)
    n = (np.abs(a - i) + np.abs(b - j)) * 2
    mine = n <= 1                                                          # in a cream one's place, or in a red one's between them
    p, q = np.floor(a), np.floor(b)
    m = (np.abs(a - p - 0.5) + np.abs(b - q - 0.5)) * 2
    for at, near, size, field, stone in ((mine, (i, j, n), cream, RED, CREAM), (~mine, (p, q, m), red, CREAM, RED)):
        at = at & skin
        for x, y in {(int(x), int(y)) for x, y in zip(near[0][at], near[1][at])}:
            here = np.nonzero(at & (near[0] == x) & (near[1] == y))[0]
            s = size(x, y)
            inside = (s - near[2][here]) * k if s > 0 else np.full(len(here), -1.0)
            c.lay(1.0, field, here, **GLOSS)
            if y == 0 and s < 0.7 and size is cream or size is red and (x, y) == (2, -1):
                c.lay(soft(inside + 0.009), GOLD, here, **METAL)
            c.lay(1.0 if s >= 1 else soft(inside), stone, here, **GLOSS)
    # the bonnet's edge: a few that get smaller from the lamp back
    for y, s in BONNET.items():
        inside = (s - (np.abs(u - y) / (LONG / 2) + np.abs(np.abs(c.x) - EDGE) / (HIGH / 2))) * k
        inside = np.where(c.on("bonnet", "wing") & (c.N[:, 2] > 0.4), inside, -1.0)
        c.lay(soft(inside + 0.009), GOLD, **METAL)
        c.lay(soft(inside), CREAM, **GLOSS)


def shapes(c, lines):
    c.lay(1.0, RED, **GLOSS)
    cloth(c, lines)
    # a gold ring round the oval
    oval = np.abs(lines["oval"](c.P)[0])
    c.lay(soft(0.030 - oval) * c.on("nose"), INK, **GLOSS)
    c.lay(band(oval, 0.007, 0.024) * c.on("nose"), GOLD, **METAL)
    c.lay(1.0, CREAM, c.on("banner", "mirror"), **GLOSS)
    # behind: a cream face, the wing red over cream with a gold edge between the two, red end plates
    c.lay(1.0, CREAM, c.on("tail", "wing_under"), **GLOSS)
    c.lay(1.0, RED, c.on("wing_top"), **GLOSS)
    c.lay(1.0, GOLD, c.lip(), **METAL)


def marks(c):
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**VINYL, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**VINYL, **kw})
    behind = lambda a, x, z=None, **kw: c.behind(a, x, z, **{**VINYL, **kw})
    light, dark = (CREAM, GOLD), (RED, INK)
    long = lambda m: T.size(T.joined(*(p for p, _k in m)))[0] / 1e3
    # numbers and plates
    panel, gold, letters = plate(226)
    flank(panel, 0.050, 0.663)
    flank(gold, 0.050, 0.663, **METAL)
    flank(letters, 0.050, 0.663)
    above(one(figures(280), CREAM), 0, -0.99)
    c.on_roof(one(figures(400), CREAM), **VINYL)
    # the team
    flank(one(roscorvo(84), CREAM), 0.050, 0.345)
    above(one(roscorvo(46), RED), 0, -0.040, only=("banner",))
    above(one(figures(52), RED), 0.420, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 16, RED, "wide"), -0.420, -0.045, only=("banner",))
    flank({s: art(emblem(82, -s), light) for s in (1, -1)}, 2.165, 1.048, only=("plate",))
    flank(one(roscorvo(16), CREAM), 2.140, 1.150, only=("plate",))
    behind(one(roscorvo(60), CREAM), 0, only=("wing_top",))
    behind(one(roscorvo(112), RED), 0, only=("wing_under",))
    behind(one(roscorvo(20), RED), 0, 0.8175)
    for s in (1, -1):
        behind(one(figures(16), INK), 0.800 * s, only=("lip",))
    # the drivers, on the roof's edge
    flank(text("  ".join(DRIVERS), 19, CREAM, "petch", spread=0.05), 0.355, 1.138, flat=False, only=("roof",), least=0.25)
    # tyres, at all four corners
    for s in (1, -1):
        c.ahead(art(T.tarvane(24), light), 0.690 * s, 0.350, **VINYL)
    flank(art(T.tarvane(40), light), -1.35, 0.752, only=("wing",))
    flank(art(T.tarvane(32), dark), 2.045 - long(T.tarvane(32)) / 2, 0.545, only=("quarter",))
    # the partners: ahead of the door on the red, behind the wheel on the cream, their rear ends in line
    for i, m in enumerate((fornastra(30), T.sorvane(30), T.nykvek(26))):
        flank(art(m, light), -0.510 - long(m) / 2, 0.712 - 0.062 * i, only=("wing",))
    for i, m in enumerate((carmolino(34), T.brevorn(36), T.koldbrik(28))):
        flank(art(m, dark), 2.045 - long(m) / 2, 0.784 - 0.066 * i, only=("quarter",))
    above(art(T.solvrik(30), dark), 0, 1.925, behind=True, only=("deck",))
    for s in (1, -1):
        above(art(T.keldrix(20), light), 0.27 * s, -1.90, only=("bonnet",))
    # the small print (the signs for the marshals and the crew at the eyes, the switches and the handles belong to the car: hardware.py)
    flank(note(("MIN 1.35 BAR COLD   95 BAR AIR JACKS",), 8, RED), 1.915, 0.838, only=("quarter",))
    flank(one(T.rounded(0, 0, 58, 43, 6), CREAM, 0.00025), HANDLE[0], HANDLE[1] - 0.0465, only=("door",))         # (under the car's own red "open", which red would hide)
    flank(note(("LIFT HERE",), 8, CREAM), 0.500, 0.236, only=("door",))
    flank(one(T.polygon([(-14, -12), (14, -12), (0, 13)]), CREAM, 0.00025), 0.500, 0.258, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, CREAM, 0), 0.0, 0.265, only=("roof", "hatch"))
    above(note(("RACE FUEL ONLY",), 10, RED), 0.79, 1.490, behind=True, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, CREAM), 0.44 * s, -1.975, only=("bonnet",))
        above(note(("NO STEP",), 10, CREAM), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 012", "BUILT FOR LIBRECORSA GT"), 9, CREAM), 0.0, -0.80, only=("bonnet",))


def roscorvo_gt(c, lines):
    shapes(c, lines)
    marks(c)
