"""
The paint template for players, from the same map the liveries are drawn on: a guide that shows every piece with its name, which way is up and
where the front is, a net of lines at even distances in the car's own space (they meet again on the next panel, so a stripe can be carried over
a shut line), and the same lines on a clear ground to lay over a livery.
"""
import numpy as np
import skia

import paint_type as T
from paint_canvas import band, drawing
from paint_map import LAYOUT, PIECES, SIZE

NAMES = {"nose": "NOSE", "bonnet": "BONNET", "roof": "ROOF", "hatch": "ROOF HATCH", "deck": "REAR DECK", "banner": "WINDSCREEN BANNER", "wing": "FRONT WING", "door": "DOOR", "cheek": "INTAKE",
         "quarter": "REAR QUARTER", "mirror": "MIRROR", "plate": "END PLATE", "tail": "TAIL", "wing_top": "REAR WING, TOP", "wing_under": "REAR WING, UNDERSIDE"}
SPACED = 0.10                    # metres between two lines of the net; every fifth is stronger


def net(c):
    """How dark the net and the body's own lines are at each texel: (thin, strong)"""
    thin, strong = np.zeros(len(c.at), np.float32), np.zeros(len(c.at), np.float32)
    wide = 1.0e-3 * 4096 / c.size
    for k, v in enumerate((c.x, c.y, c.z)):
        # only where the skin runs across the lines, or they'd be broad smears
        ok = np.abs(c.N[:, k]) < (0.62 if k != 2 else 0.55)
        if k == 0:
            ok &= np.abs(c.N[:, 0]) < 0.5
        d = np.abs((v + SPACED / 2) % SPACED - SPACED / 2)
        five = np.abs((v + SPACED * 2.5) % (SPACED * 5) - SPACED * 2.5)
        thin = np.maximum(thin, ok * band(d, -1, 0.6 * wide, wide))
        strong = np.maximum(strong, ok * band(five, -1, 0.9 * wide, wide))
    return thin, strong


def picture(c, layers, ground):
    """A picture of RGBA colours laid over a ground"""
    n = c.size
    out = np.tile(np.array(ground, np.float32), (n * n, 1))
    for cover, rgba in layers:
        a = (cover * rgba[3])[:, None]
        px = out[c.at]
        alpha = a + px[:, 3:] * (1 - a)
        px[:, :3] = (np.array(rgba[:3]) * a + px[:, :3] * px[:, 3:] * (1 - a)) / np.maximum(alpha, 1e-6)
        px[:, 3:] = alpha
        out[c.at] = px
    return out.reshape(n, n, 4)


def outlines(c, wide=3):
    """The edge of every piece, drawn just inside it"""
    m = c.which >= 0
    inner = m
    for _ in range(wide):
        inner = inner & np.roll(inner, 1, 0) & np.roll(inner, -1, 0) & np.roll(inner, 1, 1) & np.roll(inner, -1, 1)
    return (m & ~inner).ravel()[c.at].astype(np.float32)


def labels(px, c, dark, halo):
    """Writes each piece's name on it, the way it lies, with arrows to the front of the car and to its top"""
    n = c.size
    im = skia.Image.fromarray((np.clip(px, 0, 1) * 255 + 0.5).astype(np.uint8), colorType=skia.kRGBA_8888_ColorType, copy=True)
    s = skia.Surface(n, n)
    g = s.getCanvas()
    g.drawImage(im, 0, 0)
    k = n / SIZE
    for name in LAYOUT:
        x, y, quarter = LAYOUT[name]
        panel, side, kind = PIECES[name]
        m = c.texels(name)
        rows, cols = np.unravel_index(c.at[m], (n, n))
        w, h = np.ptp(cols), np.ptp(rows)
        long_ = (w if quarter % 2 == 0 else h) / k
        # the texel of the piece nearest to its middle, so the words never lie beside it
        j = np.argmin((cols - cols.mean()) ** 2 + (rows - rows.mean()) ** 2)
        text = NAMES[panel] + ("" if side == 0 else " LEFT" if side > 0 else " RIGHT")
        tall = float(np.clip(long_ / len(text) * 0.62, 15, 46))
        front = {"side": 180 if side > 0 else 0, "front": -90, "back": -90, "under": -90, "top": 180}[kind]
        g.save()
        g.translate(float(cols[j]), float(rows[j]))
        g.rotate(-90 * quarter)
        g.scale(k, -k)
        words = T.words(text, tall, "bold", spread=0.05)
        arrow = T.polygon([(-0.5, -0.16), (0.1, -0.16), (0.1, -0.46), (0.75, 0.0), (0.1, 0.46), (0.1, 0.16), (-0.5, 0.16)])
        arrow.transform(skia.Matrix.RotateDeg(front))
        items = [words, T.moved(arrow, 0, -1.55 * tall, 1.1 * tall), T.moved(T.words("GROUND" if kind in ("front", "back") else "FRONT", 0.42 * tall, "bold", spread=0.06), 0, -2.75 * tall)]
        if panel == "roof":                         # (the rule: paint_canvas.py, on_roof)
            rule = T.words("THE NUMBER READS FROM BEHIND", 0.5 * tall, "bold", spread=0.06)
            rule.transform(skia.Matrix.RotateDeg(90))
            items.append(T.moved(rule, -7.5 * tall, 0))
        for p in items:
            pen = T.ink(halo, 0.36 * tall, skia.Paint.kRound_Join)
            g.drawPath(p, pen)
        for p in items:
            g.drawPath(p, T.ink(dark))
        g.restore()
    return s.toarray(colorType=skia.kRGBA_8888_ColorType, alphaType=skia.kUnpremul_AlphaType)


def save(c, folder, name="lc-gt3-map"):
    """Writes the guide and the overlay"""
    import os

    from PIL import Image
    os.makedirs(folder, exist_ok=True)
    thin, strong = net(c)
    edge = outlines(c, max(1, round(3 * c.size / 4096)))
    tint = {"side": (0.965, 0.980, 1.0, 1.0), "top": (0.940, 0.985, 0.975, 1.0), "front": (1.0, 0.965, 0.925, 1.0), "back": (1.0, 0.965, 0.925, 1.0), "under": (0.940, 0.985, 0.975, 1.0)}
    fills = [(c.texels(k).astype(np.float32), tint[PIECES[k][2]]) for k in LAYOUT]
    ink = (0.07, 0.09, 0.13)
    guide = picture(c, fills + [(thin, (*ink, 0.20)), (strong, (*ink, 0.50)), (edge, (*ink, 1.0))], (0.79, 0.82, 0.86, 1.0))
    guide = labels(guide, c, "#12171f", "#f4f7fa")
    Image.fromarray(guide[..., :3]).quantize(48, dither=Image.Dither.NONE).save(os.path.join(folder, name + "-template.png"), optimize=True)
    over = picture(c, [(thin, (*ink, 0.28)), (strong, (*ink, 0.65)), (edge, (*ink, 1.0))], (*ink, 0.0))
    over = (np.clip(over, 0, 1) * 255 + 0.5).astype(np.uint8)
    # one colour, so a small picture: 16 steps of cover
    a = Image.fromarray((over[..., 3] // 17).astype(np.uint8), "P")
    a.putpalette([v for _ in range(16) for v in (18, 23, 31)])
    a.save(os.path.join(folder, name + "-overlay.png"), optimize=True, transparency=bytes(i * 17 for i in range(16)))


def checker(c):
    """Lays the checker on the canvas that shows how even the map is: squares of 50 texels, numbered along the sides, and letters that must read right"""
    n = c.size
    rows, cols = np.unravel_index(c.at, (n, n))
    cell = 50 * n / SIZE
    odd = ((rows // cell).astype(int) + (cols // cell).astype(int)) % 2
    big = ((rows // (4 * cell)).astype(int) * 5 + (cols // (4 * cell)).astype(int) * 3) % 6
    tones = np.array([[0.86, 0.30, 0.20], [0.95, 0.66, 0.18], [0.36, 0.62, 0.30], [0.16, 0.52, 0.66], [0.32, 0.34, 0.70], [0.62, 0.28, 0.56]], np.float32)
    c.lay(1.0, np.where(odd[:, None] == 1, np.float32([0.88, 0.89, 0.90]), tones[big] ** 1.8), coat=1.0, rough=0.35, metal=0.0)
    # a stripe drawn once from the side and once from above, and words on both flanks
    d = (c.z - 0.62) - 0.12 * (c.y + 0.2)
    c.lay(band(d, -0.020, 0.020) * c.on("wing", "door", "quarter") * (c.N[:, 2] < 0.6), "#14171c")
    c.lay(band(c.x + 0.25 * c.y, -0.020, 0.020) * (c.N[:, 2] > 0.5), "#14171c")
    for side, text in ((1, "LEFT SIDE 3"), (-1, "RIGHT SIDE 3")):
        art = drawing([(T.rounded(0, 0, 780, 150, 14), "#f4f7fa"), (T.words(text, 80, "bold", spread=0.05), "#14171c")]).fine(0.001)
        c.flank(art, 0.08, 0.40, sides=(side,))
    # and on what one sees from behind
    say = lambda text, tall: drawing([(T.words(text, tall, "bold", spread=0.05), "#14171c")]).fine(0.001)
    c.behind(say("TAIL, LEFT", 24), -0.40, 0.530)
    c.behind(say("TAIL, RIGHT", 24), 0.40, 0.530)
    c.behind(say("UNDER THE WING", 120), 0.0, only=("wing_under",))
    c.behind(say("THE WING'S LIP", 16), 0.0, only=("lip",))
    c.above(say("ON THE WING", 120), 0.0, 2.18, only=("wing_top",))

