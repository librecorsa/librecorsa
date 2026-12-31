"""The back of stand A and its two ends, whole: open stair towers with balconies, full-height round columns, seven galleries set
back behind them, solid piers with small windows, a glazed middle over the main entrance, the two red drums under the bridges.

Read from: one drone film flattened onto the back wall (positions and heights), the 2025 walk behind the stand (how the stair
towers, columns and piers are built), the 2016 film past the T1 end (the stair frame, the platform, the pads the bridge rests on).
Local axes as in mainstraight.py.
"""

import numpy as np
from PIL import Image, ImageDraw

MID = 172.55  # the middle of the building; everything below is mirrored about it
ST = [20.1 + 23.85 * k for k in range(7)]  # stair towers, from the middle outwards
PIER_IN, PIER_OUT = 35.7, 123.6  # solid piers: with the red banners, with windows
COL = 7.93  # columns
FL = [4.2 + 3.35 * k for k in range(7)]  # gallery floors
YW, YG, YC, YS = 57.0, 68.3, 69.35, 72.3  # the back wall, the galleries' edge, the columns, the stair towers' front posts
GX = (-3.2, 348.3)  # galleries run between the drums
DRUM = 184.2
DR, DY = 6.5, 61.5
LABEL = {**{(1, k): str(11 + k - 1) if k else "9-10" for k in range(7)}, **{(-1, k): str(8 - k) for k in range(7)}}
ROWS = ["17", "16", "15", "14", "13", "12", "11", "9-10", "8", "7", "6", "5", "4", "3", "2", "1"]


def stairs(g, xc, yb, yf, label=None, w=5.9, top=26.7, bal=1.9, floors=FL, roof_hole=True, lid=True):
    """an open stair tower: four posts and a lid, two flights side by side between the galleries and a balcony halfway"""
    a, b = xc - w / 2, xc + w / 2
    dz = floors[1] - floors[0]
    for x in (a, b - 0.5):
        for y in (yb + 0.15, yf - 0.5):
            g.box("bcfr", x, x + 0.5, y, y + 0.5, -0.4, top - 0.35, 4.0, top=False, bottom=False)
    if not lid:  # open to the sky (aerial): a low frame on three sides, a rail under it, the side to the deck free
        for q in ((a, a + 0.24, yb + 0.15, yf), (b - 0.24, b, yb + 0.15, yf), (a, b, yf - 0.24, yf)):
            g.box("bcfr", *q, top - 0.35, top, bottom=True)
        for z in (top - 0.62, top - 0.88):
            g.bar("brailw", (a + 0.12, yb + 0.3, z), (a + 0.12, yf - 0.1, z), 0.04)
            g.bar("brailw", (b - 0.12, yb + 0.3, z), (b - 0.12, yf - 0.1, z), 0.04)
            g.bar("brailw", (a + 0.1, yf - 0.12, z), (b - 0.1, yf - 0.12, z), 0.04)
    else:
        g.box("bcfr", a - 0.1, b + 0.1, yb, yf + 0.15, top - 0.35, top)
    if roof_hole and lid:
        t = np.linspace(0, 2 * np.pi, 17)
        [
            g.tri(
                "bdark",
                [
                    (xc, (yb + yf) / 2, top + 0.012),
                    (xc + 1.25 * np.cos(p), (yb + yf) / 2 + 1.25 * np.sin(p), top + 0.012),
                    (xc + 1.25 * np.cos(q), (yb + yf) / 2 + 1.25 * np.sin(q), top + 0.012),
                ],
                (0, 0, 1),
                np.zeros((3, 2)),
            )
            for p, q in zip(t[:-1], t[1:])
        ]

    def flight(x0, x1, y0, z0, y1, z1, out):
        n = 10
        dy, h = (y1 - y0) / n, (z1 - z0) / n
        s = np.sign(y1 - y0)
        for k in range(n):
            y, z = y0 + k * dy, z0 + (k + 1) * h
            g.quad("bstep", [(x0, y, z - h), (x1, y, z - h), (x1, y, z), (x0, y, z)], (0, -s, 0))
            g.quad("bstep", [(x0, y, z), (x1, y, z), (x1, y + dy, z), (x0, y + dy, z)], (0, 0, 1))
        g.quad("bcfr", [(x0, y0, z0 - 0.35), (x1, y0, z0 - 0.35), (x1, y1, z1 - 0.35), (x0, y1, z1 - 0.35)], (0, 0, -1))
        for x, o in ((x0, -1), (x1, 1)):  # the solid cheek with a pipe on it
            for d in (0, 0.14):
                g.quad(
                    "bcfr",
                    [(x + o * d, y0, z0 - 0.4), (x + o * d, y1, z1 - 0.4), (x + o * d, y1, z1 + 0.55), (x + o * d, y0, z0 + 0.55)],
                    (o if d else -o, 0, 0),
                )
            g.quad(
                "bcfr", [(x, y0, z0 + 0.55), (x + o * 0.14, y0, z0 + 0.55), (x + o * 0.14, y1, z1 + 0.55), (x, y1, z1 + 0.55)], (0, 0, 1)
            )
            g.bar("brailw", (x + o * 0.07, y0, z0 + 1.0), (x + o * 0.07, y1, z1 + 1.0), 0.05)

    for k, z in enumerate(floors):
        zf = z - dz / 2
        zb = 0.0 if k == 0 else floors[k - 1]
        flight(a + 0.35, xc - 0.12, yb, zb, yf, zf, 1)
        flight(xc + 0.12, b - 0.35, yf, zf, yb, z, -1)
        g.box("bcfr", a, b, yf - 0.05, yf + bal, zf - 0.32, zf)
        e = yf + bal - 0.08
        for q in (0.30, 0.55, 0.80, 1.05):
            g.bar("brailw", (a + 0.05, e, zf + q), (b - 0.05, e, zf + q), 0.045 if q > 1 else 0.03)
            for x in (a + 0.06, b - 0.06):
                g.bar("brailw", (x, yf, zf + q), (x, e, zf + q), 0.045 if q > 1 else 0.03)
        for x in np.linspace(a + 0.06, b - 0.06, 5):
            g.bar("brailw", (x, e, zf), (x, e, zf + 1.05), 0.05)
        if k == 3 and label in ROWS:
            i = ROWS.index(label)
            v0, v1 = i / len(ROWS), (i + 1) / len(ROWS)
            g.box("bred2", a + 0.3, b - 0.3, e + 0.05, e + 0.12, zf - 0.02, zf + 1.12)
            g.quad(
                "bstsign",
                [
                    (b - 0.3, e + 0.13, zf - 0.02),
                    (a + 0.3, e + 0.13, zf - 0.02),
                    (a + 0.3, e + 0.13, zf + 1.12),
                    (b - 0.3, e + 0.13, zf + 1.12),
                ],
                (0, 1, 0),
                uv=[(0, v1), (1, v1), (1, v0), (0, v0)],
            )


def pier(g, x, under, banner):
    """a solid pier up to the roof: small square windows on one side of its face and a door, or the red welcome banner"""
    a, b, y0, y1 = x - 2.8, x + 2.8, 62.0, 73.4
    g.box("bcpier", a, b, y0, y1, -0.4, under(x, y1 - 1) + 0.3, 6.0, top=False, bottom=False)
    if banner:
        g.box("bred2", x - 2.55, x + 2.55, y1, y1 + 0.10, 4.6, 30.0)
        g.quad(
            "bwelcome",
            [(x + 2.5, y1 + 0.11, 4.65), (x - 2.5, y1 + 0.11, 4.65), (x - 2.5, y1 + 0.11, 29.95), (x + 2.5, y1 + 0.11, 29.95)],
            (0, 1, 0),
            uv=[(0, 1), (1, 1), (1, 0), (0, 0)],
        )
    else:
        for z in (11.0, 16.9, 25.0):
            c = x - 0.9
            g.box("bcfr", c - 1.15, c + 1.15, y1, y1 + 0.08, z - 1.2, z + 1.2)
            g.quad(
                "bdark",
                [
                    (c - 0.95, y1 + 0.09, z - 1.0),
                    (c + 0.95, y1 + 0.09, z - 1.0),
                    (c + 0.95, y1 + 0.09, z + 1.0),
                    (c - 0.95, y1 + 0.09, z + 1.0),
                ],
                (0, 1, 0),
            )
    g.box("bdoor", x - 1.0, x + 1.0, y1, y1 + 0.05, 0.0, 2.6)


def back(g, B, over):
    q = lambda *a, **k: g.quad(*a, **k)
    x0, x1 = GX
    under = lambda x, y: over(x, y)
    rear = (0, 1, 0)
    q(
        "bbackw",
        [(x1, YW, 4.2), (x0, YW, 4.2), (x0, YW, 27.65), (x1, YW, 27.65)],
        rear,
        uv=[(0, 1), ((x1 - x0) / 23.85, 1), ((x1 - x0) / 23.85, 0), (0, 0)],
    )  # the rooms behind the galleries, seven storeys
    q(
        "bshopf",
        [(x1, 60.0, -0.4), (x0, 60.0, -0.4), (x0, 60.0, 4.0), (x1, 60.0, 4.0)],
        rear,
        uv=[(0, 1), ((x1 - x0) / 23.85, 1), ((x1 - x0) / 23.85, 0), (0, 0)],
    )
    q("bconcd", [(x0, 55.8, 11), (x1, 55.8, 11), (x1, 55.8, 27.65), (x0, 55.8, 27.65)], (0, -1, 0))
    q("bconcd", [(x0, 55.8, 27.65), (x1, 55.8, 27.65), (x1, YW, 27.65), (x0, YW, 27.65)], (0, 0, 1))
    spans = [(x0, MID - 16.6), (MID + 16.6, x1)]
    for z in FL:
        for a, b in spans:
            q("bgalf", [(a, YW, z), (b, YW, z), (b, YG, z), (a, YG, z)], (0, 0, 1))
            q("bconcd", [(a, YW, z - 0.32), (b, YW, z - 0.32), (b, YG, z - 0.32), (a, YG, z - 0.32)], (0, 0, -1))
            q("bcfr", [(a, YG, z - 0.42), (b, YG, z - 0.42), (b, YG, z + 0.04), (a, YG, z + 0.04)], rear)
            q("bcfr", [(a, YG - 0.3, z - 0.42), (b, YG - 0.3, z - 0.42), (b, YG - 0.3, z - 0.32), (a, YG - 0.3, z - 0.32)], (0, -1, 0))
            q("bcfr", [(a, YG - 0.3, z - 0.42), (b, YG - 0.3, z - 0.42), (b, YG, z - 0.42), (a, YG, z - 0.42)], (0, 0, -1))
            for h in (0.35, 0.70, 1.05):
                g.bar("brailw", (a, YG - 0.08, z + h), (b, YG - 0.08, z + h), 0.045 if h > 1 else 0.03)
            for x in np.arange(a + 1, b, 2.65):
                q(
                    "brailw",
                    [
                        (x - 0.025, YG - 0.08, z),
                        (x + 0.025, YG - 0.08, z),
                        (x + 0.025, YG - 0.08, z + 1.05),
                        (x - 0.025, YG - 0.08, z + 1.05),
                    ],
                    rear,
                )
                q(
                    "brailw",
                    [
                        (x - 0.025, YG - 0.09, z),
                        (x + 0.025, YG - 0.09, z),
                        (x + 0.025, YG - 0.09, z + 1.05),
                        (x - 0.025, YG - 0.09, z + 1.05),
                    ],
                    (0, -1, 0),
                )
    for x, o in ((x0, -1), (x1, 1)):
        q("bcpier", [(x, 55.8, -0.4), (x, YG, -0.4), (x, YG, 27.65), (x, 55.8, 27.65)], (o, 0, 0), 6.0)
    # rooms under the roof on the top gallery, white boxes with a strip of windows
    for s in (-1, 1):
        for k in range(1, 7):
            if k == 5:
                continue
            c = MID + s * (ST[k] - 11.9)
            a, b = c - 5.2, c + 5.2
            g.box("bwroom", a, b, YW + 0.2, 65.4, FL[6], 27.9, 4.0, bottom=False)
            for i in range(4):
                u = a + 1.0 + i * 2.35
                q("bdark", [(u, 65.42, 25.6), (u + 1.5, 65.42, 25.6), (u + 1.5, 65.42, 26.9), (u, 65.42, 26.9)], rear)
    # the columns, the long beam under the roof, a short post up from each
    xs = [MID + COL * k for k in range(-22, 23)]
    for x in xs:
        if not x0 + 0.5 < x < x1 - 0.5 or any(abs(abs(x - MID) - p) < 3.5 for p in (PIER_IN, PIER_OUT)):
            continue
        if abs(x - MID) < 16.6:
            continue
        g.tube("bcol", (x, YC, -0.4), (x, YC, 29.0), 0.55, 12)
        g.tube("bcol", (x, YC, 29.0), (x, YC, under(x, YC) + 0.2), 0.20, 8)
    g.tube("bcfr", (x0 - 3, YC, 29.1), (x1 + 3, YC, 29.1), 0.36, 10, caps=True)
    for s in (-1, 1):
        for k, d in enumerate(ST):
            stairs(g, MID + s * d, YG, YS, LABEL[(s, k)])
        pier(g, MID + s * PIER_IN, under, True)
        pier(g, MID + s * PIER_OUT, under, False)
        B.lathe(g.m, "bred2", (MID + s * DRUM, DY), [(DR, -0.8), (DR, 34.0)], 41, tile=4.0)
        t = np.linspace(0, 2 * np.pi, 41)
        c = (MID + s * DRUM, DY)  # a low plinth round the drum
        B.lathe(g.m, "bconc", c, [(DR + 0.5, -0.8), (DR + 0.5, 0.35), (DR, 0.35)], 41, tile=4.0)
    middle(g, under)


def middle(g, under):
    """the main entrance: slim columns and a beam in front, a wall of glass and pale panels behind, a canopy with the circuit's name over the doors"""
    q = lambda *a, **k: g.quad(*a, **k)
    a, b = MID - 16.2, MID + 16.2
    rear = (0, 1, 0)
    y = 69.4
    q("bcurtain", [(b, y, 5.4), (a, y, 5.4), (a, y, 28.4), (b, y, 28.4)], rear, uv=[(0, 1), (1, 1), (1, 0), (0, 0)])
    q(
        "bshopf",
        [(b, y - 2.0, -0.4), (a, y - 2.0, -0.4), (a, y - 2.0, 4.3), (b, y - 2.0, 4.3)],
        rear,
        uv=[(0, 1), (1.36, 1), (1.36, 0), (0, 0)],
    )
    q("bunder", [(a, y - 2.0, 4.3), (b, y - 2.0, 4.3), (b, y, 4.3), (a, y, 4.3)], (0, 0, -1))
    g.box("bcfr", a, b, y - 0.2, y + 0.1, 4.3, 5.4)
    for x, o in ((a, -1), (b, 1)):
        q("bcpier", [(x, YW, -0.4), (x, y, -0.4), (x, y, 28.9), (x, YW, 28.9)], (o, 0, 0), 6.0)
    q("bconc", [(a, YW, 28.4), (b, YW, 28.4), (b, y, 28.4), (a, y, 28.4)], (0, 0, 1))
    for k in range(-2, 3):
        x = MID + 7.85 * k
        g.box("bframe", x - 0.32, x + 0.32, 72.6, 73.3, -0.4, 28.0, top=False, bottom=False)
        g.tube("bcol", (x, 72.95, 28.9), (x, 72.95, under(x, 72.95) + 0.2), 0.2, 8)
    g.box("bframe", MID - 16.0, MID + 16.0, 72.5, 73.4, 28.0, 28.9)
    c0, c1 = MID - 14.6, MID + 14.6
    g.box("bwroom", c0, c1, y, 77.4, 4.5, 5.3)
    q("bentry", [(c1, 77.41, 4.5), (c0, 77.41, 4.5), (c0, 77.41, 5.3), (c1, 77.41, 5.3)], rear, uv=[(0, 1), (1, 1), (1, 0), (0, 0)])
    for x in (c0 + 1.2, c0 + 9.8, c1 - 9.8, c1 - 1.2):
        g.tube("bframe", (x, 76.6, -0.3), (x, 76.6, 4.5), 0.16, 10)


def end(g, B, x, sx, over):
    """behind one end of the seats: the stair frame beside the drum, the platform at the top, the square pier with the pads that carry the bridge"""
    o = lambda a: x + sx * a
    xc = o(-2.2)
    y0, e = (
        (60.9, -0.4) if sx > 0 else (62.2, 1.4)
    )  # (films from the air) towards T1 the stair stands closer to a slimmer pier, its landings end behind the pier's face
    stairs(g, xc, y0, y0 + 4.2, "17" if sx > 0 else "1", w=6.6, top=24.0, bal=2.0, floors=FL[:6])
    a, b = sorted((o(-6.2), o(e)))
    e -= 0.05
    for z in FL[:6]:
        g.box("bconc", a, b, 57.6, y0, z - 0.32, z)
        [g.bar("brailw", (o(e), 57.6, z + h), (o(e), y0, z + h), 0.045) for h in (0.35, 0.7, 1.05)]
        [g.bar("brailw", (o(e), y, z), (o(e), y, z + 1.05), 0.045) for y in np.arange(57.7, y0 + 0.1, 1.5)]
    z = 26.0
    g.box("bconc", a, b, 54.2, 61.0, z - 0.45, z)
    R = [(o(1.3), 54.3), (o(1.3), 60.9), (o(-6.1), 60.9)]
    for p, q in zip(R[:-1], R[1:]):
        for h in (0.35, 0.7, 1.05):
            g.bar("brailw", (*p, z + h), (*q, z + h), 0.045)
        for t in np.linspace(0, 1, 5):
            c = [p[i] + (q[i] - p[i]) * t for i in (0, 1)]
            g.bar("brailw", (*c, z), (*c, z + 1.05), 0.045)
    zb = over(o(-2.0), 58.4)
    c = o(-2.4 if sx < 0 else -1.3)
    h_ = 1.1 if sx < 0 else 0.72
    g.box("bcpier", c - h_, c + h_, 58.4 - h_, 58.4 + h_, -0.4, zb - 1.9, 6.0, bottom=False)
    g.box("bcpier", c - 1.6, c + 1.6, 56.8, 60.0, zb - 1.9, zb - 0.75, 6.0)
    g.box("bblk", c - 1.2, c + 1.2, 57.2, 59.6, zb - 0.75, zb - 0.45)
    g.box("bsteel", c - 1.5, c + 1.5, 56.9, 59.9, zb - 0.45, zb + 0.35)
    for y in (55.2, 60.2):
        g.box("bwroom", o(0.2) - 0.35, o(0.2) + 0.35, y - 0.3, y + 0.3, z, z + 0.75)
    a, b = sorted((o(-9.6), o(-6.2)))
    for z in FL[:6]:
        g.box("bconc", a, b, 57.6, 60.6, z - 0.32, z)  # the landings that lead on past the drum


# ---- textures ------------------------------------------------------------------------------------------------------------
def tex_rooms(noise, seed=81, W=1024, H=1008):
    """the wall behind the galleries, one stair module wide (23.85 m) and seven storeys high: pale plaster in the shade, dark openings, doors, a few lit or panelled bays"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W, H), (112, 112, 110))
    d = ImageDraw.Draw(im)
    s = H // 7
    u = W / 23.85
    for k in range(7):
        y = k * s
        d.rectangle((0, y, W, y + 10), fill=(84, 84, 83))
        x = 0.0
        while x < 23.0:
            w = float(r.choice([1.0, 2.0, 3.4, 5.0]))
            t = r.random()
            a, b = int((x + 0.15) * u), int(min(x + w, 23.7) * u)
            if t < 0.38:
                d.rectangle((a, y + 26, b, y + s - 1), fill=(34, 36, 38))
            elif t < 0.55:
                d.rectangle((a, y + 40, b, y + 104), fill=(48, 58, 62))
                [d.line((a + j * 40, y + 40, a + j * 40, y + 104), fill=(128, 130, 130), width=3) for j in range(1, max(1, (b - a) // 40))]
            elif t < 0.66:
                d.rectangle((a, y + 44, min(b, a + 42), y + s - 1), fill=(74, 78, 82))
            elif t < 0.76:
                d.rectangle((a, y + 14, b, y + s - 1), fill=(150, 150, 147))
            x += w + 0.2
    v = np.asarray(im, float)
    return Image.fromarray(np.clip(v * (1 + 0.04 * noise(r, H, 1.3, W))[..., None], 0, 255).astype(np.uint8))


def tex_shops(seed=82, W=1024, H=184):
    """the ground floor behind the columns, 23.85 x 4.3 m: glazed kiosks, roller shutters, turnstile gates, plum and red header boards"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W, H), (96, 97, 96))
    d = ImageDraw.Draw(im)
    n = 6
    w = W // n
    for k in range(n):
        a = k * w
        c = [(120, 30, 40), (66, 30, 74), (150, 152, 150)][int(r.integers(3))]
        d.rectangle((a + 8, 14, a + w - 8, 42), fill=c)
        if k % 3 == 1:
            d.rectangle((a + 12, 48, a + w - 12, H - 14), fill=(128, 130, 130))
            [d.line((a + 12, 50 + 7 * j, a + w - 12, 50 + 7 * j), fill=(104, 106, 106), width=2) for j in range(17)]
        else:
            d.rectangle((a + 12, 48, a + w - 12, H - 14), fill=(38, 50, 54))
            [d.line((a + 12 + j * (w - 24) // 3, 48, a + 12 + j * (w - 24) // 3, H - 14), fill=(140, 144, 144), width=3) for j in range(4)]
            d.rectangle((a + 20, 56, a + w - 60, 74), fill=(96, 108, 104))
    return im


def tex_curtain(seed=83, W=1024, H=720):
    """the glazed middle, 32.4 x 23 m: seven storeys, a pale spandrel under each strip of blue-grey glass"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W, H), (168, 172, 174))
    d = ImageDraw.Draw(im)
    s = H / 7
    c = W / 16
    for k in range(7):
        for i in range(16):
            g = r.uniform(0.75, 1.25)
            d.rectangle((i * c + 2, k * s + 4, (i + 1) * c - 2, k * s + s * 0.62), fill=tuple(int(v * g) for v in (58, 74, 86)))
            g = r.uniform(0.96, 1.03)
            d.rectangle((i * c + 1, k * s + s * 0.66, (i + 1) * c - 1, (k + 1) * s - 1), fill=tuple(int(v * g) for v in (182, 185, 186)))
    return im


def tex_pier(noise, seed=84, n=512):
    """fair-faced concrete, a 6 m tile: panels 3 x 1.5 m, tie holes, faint streaks"""
    r = np.random.default_rng(seed)
    v = 176 + 4 * noise(r, n, 1.3)
    s = noise(r, n, 0.6)[0]
    v = v - np.clip(s, 0, 3)[None] * 4 * np.linspace(1, 0.4, n)[:, None]
    h = n // 4
    for k in range(4):
        v[k * h : k * h + 2] -= 30
    for k in range(2):
        v[:, k * n // 2 : k * n // 2 + 2] -= 26
    for i in range(4):
        for j in range(8):
            y, x = i * h + h // 2, j * n // 8 + n // 16
            v[y - 1 : y + 2, x - 1 : x + 2] -= 50
    return Image.fromarray(np.clip(np.stack([v, v * 0.992, v * 0.97], -1), 0, 255).astype(np.uint8))


def signs_art(BK):
    """the red and white number boards of the stair towers: A, the block's number, its rows"""

    def f(BT, W, H):
        h = H / len(ROWS)
        g = ""
        F = BK._font(BK.FONTS / "chakra-petch-700-normal.woff2")
        word = lambda s, x, y, z, c: (
            f'<path transform="translate({x:.1f} {y + h * 0.5 + z * 0.35:.1f})" d="{BK.text_path(F, s, z)[0]}" fill="{c}"/>'
        )
        for i, t in enumerate(ROWS):
            y = i * h
            g += (
                BT.rect(0, y, W * 0.27, h, "#F4F3F0")
                + BT.rect(W * 0.27, y, W * 0.73, h, "#C3202C")
                + word("A", W * 0.085, y, h * 0.80, "#C3202C")
                + word(t, W * 0.33, y, h * 0.86, "#FFFFFF")
                + word("abcd", W * 0.72, y, h * 0.46, "#F6D9DB")
            )
        return g

    return f


def welcome_art(BT, W, H):
    """the banner on the two inner piers, 5 x 25.3 m: the circuit's Chinese name set downwards, white on red"""
    import json
    import brand_kit as BK

    g = (
        '<defs><linearGradient id="wb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#B3122A"/><stop offset="1" stop-color="#8E1030"/></linearGradient></defs>'
        + f'<rect width="{W}" height="{H}" fill="url(#wb)"/>'
    )
    z = json.loads(BK.ZH_CACHE.read_text())
    n = len(z["text"])
    cw = 1040.0
    s = W * 0.60 / cw
    step = H * 0.112
    y0 = H * 0.115
    for k in range(n):  # one sign at a time out of the outlined name
        cx = W / 2 - s * cw * (k + 0.5)
        y = y0 + k * step
        g += f'<clipPath id="c{k}"><rect x="{W * 0.16:.1f}" y="{y - W * 0.02:.1f}" width="{W * 0.68:.1f}" height="{W * 0.74:.1f}"/></clipPath><g clip-path="url(#c{k})"><path transform="translate({cx:.2f} {y + W * 0.56:.2f}) scale({s:.5f})" d="{z["d"]}" fill="#FFF7F2"/></g>'
    return g + BT.BADGE(W * 0.32, H * 0.905, W * 0.36)


def entry_art(BT, W, H):
    return (
        BT.rect(0, 0, W, H, "#ECEDEC")
        + BT.word("stretch_name", W * 0.5, H * 0.5, 0, "#B3122A", w=W * 0.62)[0]
        + BT.BADGE(W * 0.10, H * 0.14, H * 0.72)
        + BT.BADGE(W * 0.88, H * 0.14, H * 0.72)
    )


def materials(w, tx, conc, brand, png, noise, art):
    import brand_kit as BK

    P = lambda f, *a: tx(png(f(*a)))
    return {
        "bgalf": w.material("Bld_Gallery_Floor", (0.33, 0.325, 0.31), 0.92, tex=conc),
        "bcfr": w.material("Bld_Step_Frame", (0.54, 0.525, 0.49), 0.9, tex=conc, double=True),
        "bstep": w.material("Bld_Step_Tread", (0.46, 0.45, 0.425), 0.92, tex=conc, double=True),
        "bcpier": w.material("Bld_Pier", (1, 1, 1), 0.88, tex=P(tex_pier, noise), double=True),
        "bred2": w.material("Bld_Drum_Red", (0.66, 0.022, 0.030), 0.55),
        "bwroom": w.material("Bld_Roof_Room", (0.74, 0.75, 0.75), 0.75, tex=conc),
        "bbackw": w.material("Bld_Gallery_Rooms", (0.33, 0.325, 0.31), 0.85, tex=P(tex_rooms, noise), double=True),
        "bshopf": w.material("Bld_Concourse_Shops", (0.95, 0.95, 0.95), 0.4, tex=P(tex_shops)),
        "bcurtain": w.material("Bld_Entrance_Glass", (1, 1, 1), 0.18, tex=P(tex_curtain), metal=0.2, double=True),
        "bstsign": w.material(
            "Bld_Tower_Numbers", (1, 1, 1), 0.6, tex=w.texture(art(brand, "lc_stand_numbers", 1024, 3456, (512, 1728), signs_art(BK)))
        ),
        "bwelcome": w.material(
            "Bld_Welcome_Banner", (1, 1, 1), 0.7, tex=w.texture(art(brand, "lc_welcome", 512, 2560, (256, 1280), welcome_art))
        ),
        "bentry": w.material("Bld_Entrance_Name", (1, 1, 1), 0.6, tex=w.texture(art(brand, "lc_entry", 4096, 112, (2048, 56), entry_art))),
    }
