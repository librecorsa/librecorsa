"""
Lettering and marks for the liveries, as skia drawings in millimetres with y up. The faces are the open ones the site uses (Chakra Petch,
Geist and Orbitron, all under the SIL Open Font License) and my own stroke letters. Every firm here is invented: each name was looked up,
and none belongs to a real one that I could find.
"""
import io
import math
import os
import re

import numpy as np
import skia

import lettering

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../.."))
FACES = {"petch": ("chakra-petch-700-normal", {}), "petch-i": ("chakra-petch-700-italic", {}), "petch-6": ("chakra-petch-600-normal", {}), "wide": ("orbitron-variable", {"wght": 900}),
         "wide-6": ("orbitron-variable", {"wght": 600}), "black": ("geist-variable", {"wght": 900}), "bold": ("geist-variable", {"wght": 700}), "plain": ("geist-variable", {"wght": 500}),
         "mono": ("geist-mono-variable", {"wght": 600})}
_open = {}


def face(name):
    if name not in _open:
        from fontTools.ttLib import TTFont
        from fontTools.varLib import instancer
        file, axes = FACES[name]
        f = TTFont(os.path.join(ROOT, "src/app/fonts", file + ".woff2"))
        if axes:
            f = instancer.instantiateVariableFont(f, axes)
        f.flavor = None
        b = io.BytesIO()
        f.save(b)
        _open[name] = skia.Typeface.MakeFromData(skia.Data.MakeWithCopy(b.getvalue()))
    return _open[name]


def ink(colour, width=None, join=skia.Paint.kMiter_Join, cap=skia.Paint.kButt_Cap):
    """Paint of a colour "#rrggbb"; with `width` it draws lines that wide"""
    p = skia.Paint(AntiAlias=True, Color=skia.Color(*(int(colour[i:i + 2], 16) for i in (1, 3, 5))))
    if width:
        p.setStyle(skia.Paint.kStroke_Style)
        p.setStrokeWidth(width)
        p.setStrokeJoin(join)
        p.setStrokeCap(cap)
        p.setStrokeMiter(8)
    return p


def words(text, tall, face_="petch", stretch=1.0, lean=0.0, spread=0.0, side=0):
    """The outline of a line of text whose capitals are `tall` mm high, its middle at 0 (side 0), or starting (1) or ending (-1) there.
    `stretch`: its width against the face's own; `lean`: how far it leans to the right for each mm up; `spread`: more room between letters, as a share of `tall`"""
    if face_ == "strokes":
        lines, _w = lettering.strokes(text, tall, lean=lean, gap=0.24 + spread)
        path, p = skia.Path(), skia.Path()
        for q in lines:
            p.moveTo(*map(float, q[0]))
            for k in q[1:]:
                p.lineTo(*map(float, k))
            if np.allclose(q[0], q[-1]):
                p.close()
        pen = ink("#000000", tall * 0.2)
        pen.setStrokeMiter(1.9)
        pen.getFillPath(p, path)
    else:
        f = skia.Font(face(face_), 1000)
        f.setLinearMetrics(True)
        f.setHinting(skia.FontHinting.kNone)
        k = tall / f.getPath(f.textToGlyphs("H")[0]).getBounds().height()
        path, x = skia.Path(), 0.0
        glyphs = f.textToGlyphs(text)
        for g, w in zip(glyphs, f.getWidths(glyphs)):
            q = f.getPath(g)
            if q is not None:
                path.addPath(q, x, 0)
            x += w + spread * tall / k
        path.transform(skia.Matrix.MakeAll(k * stretch, -k * lean, 0, 0, -k, 0, 0, 0, 1))
    b = path.computeTightBounds()
    path.offset(-b.centerX() if side == 0 else -b.left() if side > 0 else -b.right(), -tall / 2 if face_ != "strokes" else 0.0)
    return path


def size(path):
    b = path.computeTightBounds()
    return b.width(), b.height()


def svg(d, transform=None):
    """An outline written the way SVG writes it (its y runs down)"""
    p, at, start, last = skia.Path(), (0.0, 0.0), (0.0, 0.0), None
    todo = re.findall(r"[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?", d)
    takes = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "Q": 4, "A": 7, "Z": 0}
    while todo:
        c = todo.pop(0) if todo[0].isalpha() else {"M": "L", "m": "l"}.get(last, last)
        last, k = c, c.upper()
        v = [float(todo.pop(0)) for _ in range(takes[k])]
        if c.islower():
            v = [v[0] + at[1]] if k == "V" else [v[0] + at[0]] if k == "H" else v[:5] + [v[5] + at[0], v[6] + at[1]] if k == "A" else [q + at[i % 2] for i, q in enumerate(v)]
        if k == "Z":
            p.close()
            at = start
            continue
        if k == "A":
            p.arcTo(v[0], v[1], v[2], skia.Path.kLarge_ArcSize if v[3] else skia.Path.kSmall_ArcSize, skia.PathDirection.kCW if v[4] else skia.PathDirection.kCCW, v[5], v[6])
        else:
            v = [v[0], at[1]] if k == "H" else [at[0], v[0]] if k == "V" else v
            {"M": p.moveTo, "C": p.cubicTo, "Q": p.quadTo}.get(k, p.lineTo)(*v)
        at = (v[-2], v[-1])
        start = at if k == "M" else start
    if transform:
        p.transform(transform)
    return p


def polygon(points, close=True):
    p = skia.Path()
    p.moveTo(*map(float, points[0]))
    for q in points[1:]:
        p.lineTo(*map(float, q))
    if close:
        p.close()
    return p


def moved(path, x=0.0, y=0.0, k=1.0):
    p = skia.Path(path)
    p.transform(skia.Matrix.MakeAll(k, 0, x, 0, k, y, 0, 0, 1))
    return p


def rounded(x, y, w, h, r):
    """A rounded box about (x, y)"""
    p = skia.Path()
    p.addRoundRect(skia.Rect.MakeXYWH(x - w / 2, y - h / 2, w, h), r, r)
    return p


def joined(*paths):
    out = skia.Path()
    for p in paths:
        out.addPath(p)
    return out


# ---------------------------------------------------------------------------------------------------------------------
# LibreCorsa's own: the wordmark's letters (public/branding/librecorsa-logo-mono.svg) and the badge
# ---------------------------------------------------------------------------------------------------------------------
def librecorsa(tall, side=0):
    """The wordmark's outline, its letters `tall` mm high"""
    with open(os.path.join(ROOT, "public/branding/librecorsa-logo-mono.svg")) as f:
        text = f.read()
    text = text[text.index("</mask>"):]
    groups = re.findall(r'<path[^>]*? d="([^"]+)"', text)
    letters = joined(*(svg(d) for d in groups[1:3]))
    b = letters.computeTightBounds()
    k = tall / b.height()
    letters.transform(skia.Matrix.MakeAll(k, 0, -k * (b.centerX() if side == 0 else b.left() if side > 0 else b.right()), 0, -k, k * b.centerY(), 0, 0, 1))
    return letters


# ---------------------------------------------------------------------------------------------------------------------
# The partners' marks: each a sign and a name of its own, drawn about (0, 0) in one or two colours: mark(tall) -> [(outline, which colour)]
# ---------------------------------------------------------------------------------------------------------------------
def beside(sign, name, gap):
    """A sign and to its right a name, together about (0, 0)"""
    (w, _h), (v, _k) = size(joined(*(p for p, _c in sign))), size(name)
    x = -(w + gap + v) / 2
    b = joined(*(p for p, _c in sign)).computeTightBounds()
    return [(moved(p, x - b.left()), c) for p, c in sign] + [(moved(name, x + w + gap + v / 2), 0)]


def tarvane(t):
    """Tyres: three bars of tread that lean, one after the other"""
    bar = [polygon([(x, -t / 2), (x + 0.17 * t, -t / 2), (x + 0.45 * t, t / 2), (x + 0.28 * t, t / 2)]) for x in (0, 0.27 * t, 0.54 * t)]
    return beside([(bar[0], 0), (bar[1], 0), (bar[2], 1)], words("TARVANE", t, "strokes"), 0.30 * t)


def mordane(t):
    """Brakes: a disc with a bite taken out by its caliper"""
    p = skia.Path()
    p.addCircle(0, 0, t * 0.56)
    q = skia.Path()
    q.addCircle(0, 0, t * 0.20)
    ring = skia.Op(p, q, skia.PathOp.kDifference_PathOp)
    bite = polygon([(0, 0), (t, 0.62 * t), (t, -0.05 * t)])
    return beside([(skia.Op(ring, bite, skia.PathOp.kDifference_PathOp), 0), (skia.Op(skia.Op(ring, polygon([(0.05 * t, 0.02 * t), (t, 0.50 * t), (t, 0.06 * t)]), skia.PathOp.kIntersect_PathOp), rounded(0, 0, 9 * t, 9 * t, 0), skia.PathOp.kIntersect_PathOp), 1)],
                  words("Mordane", t * 0.92, "black", stretch=1.02), 0.24 * t)


def keldrix(t):
    """Electronics: the name in wide letters with a line through its foot"""
    name = words("KELDRIX", t, "wide", stretch=0.94)
    return [(name, 0), (rounded(0, -0.82 * t, size(name)[0], 0.14 * t, 0), 1)]


def ostrivane(t):
    """Fire systems: a drop in a shield"""
    s = polygon([(-0.44 * t, 0.55 * t), (0.44 * t, 0.55 * t), (0.44 * t, -0.10 * t), (0, -0.62 * t), (-0.44 * t, -0.10 * t)])
    d = svg("M0 0C.5 .62 .62 .82 .62 1.06A.62 .62 0 1 1 -.62 1.06C-.62 .82 -.5 .62 0 0Z", skia.Matrix.MakeAll(0.40 * t, 0, 0, 0, -0.40 * t, 0.36 * t, 0, 0, 1))
    return beside([(skia.Op(s, d, skia.PathOp.kDifference_PathOp), 1)], words("OSTRIVANE", 0.86 * t, "petch-6", spread=0.05), 0.26 * t)


def sorvane(t):
    """Seats and belts: a buckle's two halves"""
    a = skia.Op(rounded(-0.30 * t, 0, 0.44 * t, t, 0.12 * t), rounded(-0.12 * t, 0, 0.30 * t, 0.36 * t, 0), skia.PathOp.kDifference_PathOp)
    b = joined(rounded(0.30 * t, 0, 0.44 * t, t, 0.12 * t), rounded(0.06 * t, 0, 0.26 * t, 0.24 * t, 0))
    return beside([(a, 0), (b, 1)], words("sorvane", t, "bold", spread=-0.02), 0.26 * t)


def solvrik(t):
    """Oils: a ring with a drop's tail"""
    p, q = skia.Path(), skia.Path()
    p.addCircle(0, 0, 0.60 * t)
    tail = polygon([(0, 0), (0, 0.60 * t), (0.62 * t, 0.62 * t), (0.60 * t, 0)])
    q.addCircle(0, 0, 0.27 * t)
    return beside([(skia.Op(skia.Op(p, tail, skia.PathOp.kUnion_PathOp), q, skia.PathOp.kDifference_PathOp), 1)], words("SOLVRIK", t, "black", lean=0.21, stretch=0.98), 0.24 * t)


def koldbrik(t):
    """Cooling: a radiator's fins"""
    fins = [(rounded((i - 2) * 0.24 * t, 0, 0.12 * t, (1.0 if i % 2 else 0.72) * t * 1.1, 0.02 * t), i % 2) for i in range(5)]
    return beside(fins, words("KOLDBRIK", 0.94 * t, "bold", stretch=0.92, spread=0.03), 0.26 * t)


def brevorn(t):
    """Fuel: the name in a flag that leans"""
    name = words("BREVORN", 0.80 * t, "petch-i")
    w = size(name)[0] / 2 + 0.42 * t
    flag = polygon([(-w - 0.16 * t, -0.68 * t), (w - 0.16 * t, -0.68 * t), (w + 0.16 * t, 0.68 * t), (-w + 0.16 * t, 0.68 * t)])
    return [(skia.Op(flag, name, skia.PathOp.kDifference_PathOp), 0)]


def skorvek(t):
    """Data: steps that climb, and the name in type of one width"""
    steps = [(rounded(i * 0.30 * t, -0.5 * t + (0.17 + 0.165 * i) * t, 0.22 * t, (0.34 + 0.33 * i) * t, 0), 1 if i == 2 else 0) for i in range(3)]
    return beside(steps, words("skorvek/data", 0.98 * t, "mono", spread=-0.06), 0.28 * t)


def nykvek(t):
    """Labs: a hexagon with a drop of colour in it"""
    a = [math.radians(90 + 60 * i) for i in range(6)]
    path = skia.Path()
    ink("#000000", 0.13 * t).getFillPath(polygon([(0.56 * t * math.cos(k), 0.56 * t * math.sin(k)) for k in a]), path)
    dot = skia.Path()
    dot.addCircle(0, 0, 0.21 * t)
    return beside([(path, 0), (dot, 1)], words("NYKVEK LABS", 0.84 * t, "bold", spread=0.08), 0.36 * t)


def dornvek(t, face_="wide"):
    """The title partner: wide letters, the V cut out of a bar that runs on under them"""
    return [(words("DORNVEK", t, face_, stretch=1.0, lean=0.16), 0)]


def put(c, mark, colours, x=0.0, y=0.0):
    """Draws a mark's outlines on a canvas at (x, y), in its colours"""
    for path, k in mark:
        c.drawPath(moved(path, x, y), ink(colours[min(k, len(colours) - 1)]))


def extent(mark):
    return size(joined(*(p for p, _c in mark)))
