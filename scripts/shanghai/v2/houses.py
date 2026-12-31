"""The ordinary buildings round the circuit: the red-roofed houses and sheds west of T6, the driving school's offices and halls inside T8, the hall under solar panels south of the main stand, the
blue-roofed hall outside T14, the works on the horizon. What each one is (roof kind, colour) was read off the aerial of 2025; outlines from the map; walls, windows and doors are ordinary ones of their
kind. All local (x, y, z); called by buildings.py."""

import numpy as np
from shapely.geometry import Polygon

KIND = {
    **{i: ("gable", dict(roof="hred", wall="hhouse", h=4.6, pitch=0.36, over=0.7)) for i in ("157875751", "157875761", "157875772")},
    **{i: ("gable", dict(roof="hcorred", wall="hshed", h=6.4, pitch=0.16, over=0.35)) for i in ("157875752", "157875756")},
    **{
        i: ("gable", dict(roof="hcorcream", wall="hshed", h=4.2, pitch=0.10, over=0.3, doors=3))
        for i in ("157211255", "164317423", "157272733")
    },
    "157211254": ("gable", dict(roof="hcormaroon", wall="hhouse", h=4.0, pitch=0.24, over=0.6)),
    "156965173": ("gable", dict(roof="hcorblue", wall="hshed", h=9.0, pitch=0.10, over=0.4, doors=4)),
    "157211256": ("flat", dict(wall="hoffice", floors=1, sky=4)),
    "164317393": ("flat", dict(wall="hoffice", floors=1, sky=1)),
    "164317417": ("flat", dict(wall="hoffice", floors=1, sky=2)),
    "164317421": ("flat", dict(wall="hhouse", floors=1, solar=True)),
    "157875743": ("flat", dict(wall="hhouse", floors=1)),
    "158530853": ("flat", dict(wall="hoffice", floors=2, solar=True)),
    "156965175": ("gallery", dict(roof="hbrown", h=2.9)),
    **{i: ("carport", {}) for i in ("158530849", "158530851", "158530852")},
    **{i: None for i in ("156965158", "156965161", "156965179")},
    "157875743": ("gable", dict(roof="hgrey", wall="hhouse", h=5.6, pitch=0.30, over=0.7)),
}  # None: only yards and rubble are left there


def ccw(q):
    q = np.asarray(q, float)
    q = q[:-1] if np.allclose(q[0], q[-1]) else q
    return q if 0.5 * np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1]) > 0 else q[::-1]


def inset(q, d):
    """the ring d metres inside (outside if negative), vertex for vertex"""
    a, b = np.roll(q, 1, 0), np.roll(q, -1, 0)
    e0, e1 = q - a, b - q
    e0 /= np.linalg.norm(e0, axis=1, keepdims=True)
    e1 /= np.linalg.norm(e1, axis=1, keepdims=True)
    n0, n1 = np.c_[-e0[:, 1], e0[:, 0]], np.c_[-e1[:, 1], e1[:, 0]]
    k = 1 + (n0 * n1).sum(1, keepdims=True)
    return q + (n0 + n1) / np.maximum(k, 0.35) * d


def clean(q, tol=0.35):
    """the outline without its needless points (they would tear the parapet)"""
    p = Polygon(q).buffer(0).simplify(tol)
    return ccw(np.array(p.exterior.coords))


SHEET = {"hoffice": (4, 2), "hhouse": (2, 1), "hshed": (2, 1), "hrender": (1, 1)}  # bays and floors on one picture


def walls(m, key, q, g, z0, z1, bay, storey, foot=True):
    """walls with whole bays on every side; g: the ground"""
    cu, cv = SHEET[key]
    for j, (p, r) in enumerate(zip(q, np.roll(q, -1, 0))):
        l = np.linalg.norm(r - p)
        n = l / bay
        n = max(1, round(n)) if n > 0.6 else n
        v = (z1 - z0) / storey / cv
        o = (j % cu) / cu
        n = n / cu + o
        m._quad(key, (*p, z0), (*r, z0), (*r, z1), (*p, z1), [(o, v), (n, v), (n, 0), (o, 0)])
    if foot:
        m.prism("hplinth", inset(q, -0.05), g - 1.2, z0 + 0.25, tile=4.0)


def edge_band(m, key, q0, q1, z):
    """a level band between two rings (outer, inner)"""
    for a, b, c, d in zip(q0, np.roll(q0, -1, 0), np.roll(q1, -1, 0), q1):
        m._quad(key, (*a, z), (*b, z), (*c, z), (*d, z), tile=4.0)


def door(m, p, t, n, g, w=2.6, h=2.7, canopy=True, key="hdoor"):
    a, b = p - t * w / 2, p + t * w / 2
    o = n * 0.05
    m.prism(key, [a, b, b + o, a + o], g, g + h, tile=w)
    if canopy:
        c, d = a - t * 0.5, b + t * 0.5
        m.prism("bpanel", [c, d, d + n * 1.5, c + n * 1.5], g + h + 0.25, g + h + 0.43, bottom=True)
        m.prism("hplinth", [c, d, d + n * 1.7, c + n * 1.7], g - 0.8, g + 0.14)


def longest(q, k=0):
    l = np.linalg.norm(np.roll(q, -1, 0) - q, axis=1)
    i = np.argsort(-l)[k]
    a, b = q[i], q[(i + 1) % len(q)]
    t = (b - a) / l[i]
    return a, b, t, np.array([t[1], -t[0]]), l[i]


def gable(m, g, q, roof, wall, h, pitch, over, doors=0, lean=False):
    """a house or shed under one ridge along its long side"""
    q = np.array(Polygon(q).minimum_rotated_rectangle.exterior.coords)[:4]
    q = ccw(q)
    if np.linalg.norm(q[1] - q[0]) < np.linalg.norm(q[2] - q[1]):
        q = np.roll(q, -1, 0)
    u, v = q[1] - q[0], q[3] - q[0]
    A, B = np.linalg.norm(u), np.linalg.norm(v)
    u, v = u / A, v / B
    at = lambda x, y, z: (*(q[0] + u * x + v * y), z)
    H = h + pitch * B / 2
    storey = 3.3 if wall == "hhouse" else h
    z0 = g
    bay = 5.0 if wall == "hhouse" else 6.0
    walls(m, wall, q, g, z0, g + h, bay, storey if wall == "hhouse" else h)
    for x, s in ((0.0, -1), (A, 1)):  # the gable ends
        a, b, c = at(x, 0, g + h), at(x, B, g + h), at(x, B / 2, g + H)
        t = [a, b, c] if s > 0 else [b, a, c]
        m.add(
            "hrender" if wall == "hhouse" else "hsheet",
            np.array(t, float),
            [[*(u * s), 0]] * 3,
            [(0, 0), (B / 6, 0), (B / 12, -(H - h) / 6)],
            [[0, 1, 2]],
        )
    e = over
    ze = g + h - pitch * e
    tk = 0.16
    for s in (0, 1):  # two slopes, their undersides and edges
        y0, y1 = (-e, B / 2) if s == 0 else (B + e, B / 2)
        r = [at(-e, y0, ze + tk), at(A + e, y0, ze + tk), at(A + e, y1, g + H + tk), at(-e, y1, g + H + tk)]
        L = np.hypot(B / 2 + e, H - h + pitch * e)
        U = (A + 2 * e) / 4
        uv = [(0, L / 4), (U, L / 4), (U, 0), (0, 0)]
        m._quad(roof, *(r if s == 0 else [r[1], r[0], r[3], r[2]]), uv if s == 0 else [uv[1], uv[0], uv[3], uv[2]])
        w = [(p[0], p[1], p[2] - tk) for p in r]
        m._quad("hrender", *([w[1], w[0], w[3], w[2]] if s == 0 else w), tile=4.0)
        lo = [w[0], w[1], r[1], r[0]]
        m._quad("bpanel", *(lo if s == 0 else [lo[1], lo[0], lo[3], lo[2]]), tile=4.0)
        for i, sg in ((0, -1), (1, 1)):
            j = 3 if i == 0 else 2
            f = [w[i], w[j], r[j], r[i]]
            f = f if (s == 0) == (sg > 0) else [f[1], f[0], f[3], f[2]]
            m._quad("bpanel", *f, tile=4.0)
    cap = [q[0] + u * x + v * y for x, y in ((-e, B / 2 - 0.22), (A + e, B / 2 - 0.22), (A + e, B / 2 + 0.22), (-e, B / 2 + 0.22))]
    m.prism(roof, cap, g + H + 0.05, g + H + tk + 0.07, tile=4.0)
    if wall == "hhouse":
        for k in (0.3, 0.72):
            door(m, q[0] + u * A * k, u, -v, g, 1.6, 2.4)
        for x in (A * 0.24,):
            c = q[0] + u * x + v * B * 0.66
            m.prism(
                "hbrick",
                [c + u * a + v * b for a, b in ((-0.45, -0.45), (0.45, -0.45), (0.45, 0.45), (-0.45, 0.45))],
                g + h,
                g + H + 0.7,
                tile=2.0,
            )
    for k in range(doors):  # roller doors along the front
        p = q[0] + u * A * (k + 0.5) / doors
        w = min(4.6, A / doors * 0.6)
        m.prism(
            "hroller",
            [p - u * w / 2 - v * 0.06, p + u * w / 2 - v * 0.06, p + u * w / 2, p - u * w / 2],
            g,
            g + min(4.3, h - 1.1),
            tile=4.0,
        )
        m.prism(
            "bpanel",
            [p - u * (w / 2 + 0.2) - v * 0.9, p + u * (w / 2 + 0.2) - v * 0.9, p + u * (w / 2 + 0.2), p - u * (w / 2 + 0.2)],
            g + min(4.3, h - 1.1) + 0.12,
            g + min(4.3, h - 1.1) + 0.24,
            bottom=True,
        )
    if B > 16:
        for x in np.arange(6.0, A - 4, 9.0):
            c = q[0] + u * x + v * B / 2
            m.prism(
                "bsteel", [c + u * a + v * b for a, b in ((-1.4, -0.4), (1.4, -0.4), (1.4, 0.4), (-1.4, 0.4))], g + H + 0.1, g + H + 0.75
            )  # ridge vents


def flat(m, g, q, wall, floors, sky=0, solar=False, storey=3.6, seed=0):
    """rendered walls with a row of windows a floor, a parapet round a gravelled roof with what stands on one"""
    q = clean(q)
    r = np.random.default_rng(int(abs(q).sum() * 10) + seed)
    h = g + storey * floors + 0.3
    top = h + 0.75
    i_ = inset(q, 0.28)
    walls(m, wall, q, g, g + 0.3, h, 4.0 if wall == "hoffice" else 5.0, storey if wall == "hoffice" else 3.6)
    for p, s in zip(q, np.roll(q, -1, 0)):
        m._quad("hrender", (*p, h), (*s, h), (*s, top), (*p, top), tile=6.0)
    edge_band(m, "bpanel", inset(q, -0.06), i_, top)
    z = h + 0.12
    for p, s in zip(inset(q, -0.06), np.roll(inset(q, -0.06), -1, 0)):
        m._quad("bpanel", (*p, top - 0.14), (*s, top - 0.14), (*s, top), (*p, top), tile=4.0)
    for p, s in zip(i_, np.roll(i_, -1, 0)):
        m._quad("hrender", (*s, z - 0.1), (*p, z - 0.1), (*p, top), (*s, top), tile=6.0)
    m.prism("hroof", i_, z - 0.02, z, tile=12.0)
    a, b, t, n, l = longest(q)
    v = -n
    I = Polygon(q).buffer(-1.6)
    busy = []

    def put(w, d, c=None):
        for _ in range(60):
            p = (
                np.array([r.uniform(q[:, 0].min(), q[:, 0].max()), r.uniform(q[:, 1].min(), q[:, 1].max())])
                if c is None
                else np.asarray(c, float)
            )
            R = [p + t * x + v * y for x, y in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))]
            P = Polygon(R)
            if I.contains(P) and not any(P.buffer(0.5).intersects(o) for o in busy):
                busy.append(P)
                return R
            if c is not None:
                return None

    R = put(4.2, 3.0)
    if R is not None:
        m.prism("hrender", R, z, z + 2.5, tile=6.0, topkey="hroof")
        m.prism("bpanel", inset(ccw(R), -0.12), z + 2.5, z + 2.64, bottom=True)
        p = (R[0] + R[1]) / 2
        door(m, p, t, -v, z, 1.0, 2.05, canopy=False)  # the stairs' head
    for k in range(sky):
        R = put(9.0 if sky == 1 else 6.0, 1.8)
        if R is not None:
            m.prism("bpanel", R, z, z + 0.45)
            m.prism("bglass", inset(ccw(R), 0.12), z + 0.45, z + 0.62, tile=3.0)
    if solar:  # rows of panels, tilted a little
        c = np.array(Polygon(q).centroid.coords[0])
        D = np.hypot(*np.ptp(q, axis=0)) / 2
        for y in np.arange(-D, D, 2.7):
            for x in np.arange(-D, D, 6.3):
                R = [c + t * (x + a_) + v * (y + b_) for a_, b_ in ((0, 0), (6.0, 0), (6.0, 2.0), (0, 2.0))]
                P = Polygon(R)
                if not Polygon(q).buffer(-1.0).contains(P) or any(P.intersects(o) for o in busy):
                    continue
                e0, e1 = z + 0.25, z + 0.62
                m._quad("hsolar", (*R[0], e0), (*R[1], e0), (*R[2], e1), (*R[3], e1), [(0, 1), (3, 1), (3, 0), (0, 0)])
                m._quad("bpanel", (*R[1], e0 - 0.05), (*R[0], e0 - 0.05), (*R[3], e1 - 0.05), (*R[2], e1 - 0.05), tile=4.0)
                m._quad("bpanel", (*R[2], z), (*R[3], z), (*R[3], e1), (*R[2], e1), tile=4.0)
    for k in range(int(np.clip(Polygon(q).area / 130, 2, 12)) if not solar else 3):  # air conditioners
        R = put(1.5, 1.1)
        if R is not None:
            m.prism("hunit", R, z + 0.12, z + 1.15, tile=1.5, topkey="hfan")
    door(m, (a + b) / 2, t, n, g, 3.2, 2.7)
    if l > 26:
        door(m, a + (b - a) * 0.14, t, n, g, 1.3, 2.2)
    c, d, t2, n2, l2 = longest(q, 1)
    door(m, (c + d) / 2, t2, n2, g, 1.8, 2.4)
    for x in (0.02, 0.98):
        p = a + (b - a) * x
        m.prism("bpanel", [p - t * 0.06, p + t * 0.06, p + t * 0.06 + n * 0.12, p - t * 0.06 + n * 0.12], g, h + 0.3)  # rain pipes


def gallery(m, g, q, roof, h):
    """a low garden walk with a tiled roof, open between its posts on the inner side"""
    q = clean(q)
    o, i_, k = inset(q, -0.6), inset(q, 0.0), inset(q, 1.9)
    walls(m, "hrender", i_, g, g, g + h, 5.0, 3.3)
    for a, b, c, d in zip(o, np.roll(o, -1, 0), np.roll(k, -1, 0), k):
        l = np.linalg.norm(b - a)
        m._quad(roof, (*a, g + h), (*b, g + h), (*c, g + h + 1.1), (*d, g + h + 1.1), [(0, 0.65), (l / 4, 0.65), (l / 4, 0), (0, 0)])
    m.prism("bpanel", o, g + h - 0.14, g + h, top=False, bottom=True)
    K = Polygon(k).buffer(0)
    if K.area > 1:
        m.prism(roof, k, g + h + 1.0, g + h + 1.1, tile=4.0)
    for j in range(len(q)):
        a, b = q[j], q[(j + 1) % len(q)]
        l = np.linalg.norm(b - a)
        t = (b - a) / l
        n = np.array([t[1], -t[0]])
        for x in np.arange(2.5, l - 1.5, 5.0):
            p = a + t * x
            m.prism("bdark", [p - t * 0.8, p + t * 0.8, p + t * 0.8 + n * 0.04, p - t * 0.8 + n * 0.04], g + 0.9, g + 2.1, bottom=True)


def carport(m, g, q):
    q = ccw(np.array(Polygon(q).minimum_rotated_rectangle.exterior.coords)[:4])
    for p in inset(q, 0.4):
        m.prism("bsteel", [p + d for d in np.array([(-0.06, -0.06), (0.06, -0.06), (0.06, 0.06), (-0.06, 0.06)])], g - 0.3, g + 2.4)
    m.prism("bpanel", q, g + 2.4, g + 2.55, bottom=True)


def works(m, g, q, h):
    """a works hall on the horizon: sheeted walls with a high strip of windows, a parapet, rows of rooflights, vents"""
    q = clean(q, 1.0)
    i_ = inset(q, 0.4)
    walls(m, "hshed", q, g, g, g + h, 6.0, h)
    top = g + h + 0.7
    for p, s in zip(q, np.roll(q, -1, 0)):
        m._quad("bpanel", (*p, g + h), (*s, g + h), (*s, top), (*p, top), tile=6.0)
    edge_band(m, "bpanel", q, i_, top)
    for p, s in zip(i_, np.roll(i_, -1, 0)):
        m._quad("bpanel", (*s, g + h), (*p, g + h), (*p, top), (*s, top), tile=6.0)
    m.prism("hcorcream", i_, g + h + 0.1, g + h + 0.12, tile=4.0)
    a, b, t, n, l = longest(q)
    I = Polygon(q).buffer(-4)
    c = np.array(Polygon(q).centroid.coords[0])
    D = np.hypot(*np.ptp(q, axis=0)) / 2
    e = 18.0 if Polygon(q).area < 9000 else 30.0
    for x in np.arange(-D, D, e):
        for y in np.arange(-D, D, e * 0.75):
            R = [c + t * (x + a_) - n * (y + b_) for a_, b_ in ((0, 0), (e * 0.55, 0), (e * 0.55, 1.6), (0, 1.6))]
            if I.contains(Polygon(R)):
                m.prism("bglass", R, g + h + 0.1, g + h + 0.55, tile=3.0)
    for k in range(max(1, int(l / 34))):
        p = a + t * l * (k + 0.5) / max(1, int(l / 34))
        m.prism("hroller", [p - t * 2.4, p + t * 2.4, p + t * 2.4 + n * 0.06, p - t * 2.4 + n * 0.06], g, g + 4.4, tile=4.0)


def build(B, m, i, q, h):
    """the building with map id i on outline q (local); h: the height the caller would give a plain one"""
    g = B.ground(*np.asarray(q)[:-1].mean(0))
    q = ccw(q)
    a = Polygon(q).area
    k = KIND.get(i, "?")
    if k is None:
        return
    if k != "?":
        return globals()[k[0]](m, g, q, **k[1])
    if a < 150:
        return gable(m, g, q, "hgrey", "hhouse", 3.4, 0.40, 0.5)
    if a < 900:
        return flat(m, g, q, "hhouse", 1 if h < 6 else 2)
    return works(m, g, q, 6.2 if q[:, 0].mean() * 0 + np.linalg.norm(q.mean(0)) > 1500 else max(h, 8.0))


# ---- pictures (own work, seeded) ----------------------------------------------------------------------------------------
def tex(Image, ImageDraw):
    r = np.random.default_rng(97)
    from scipy.ndimage import gaussian_filter

    def grime(im, k=7, s=22):
        a = np.asarray(im, float)
        n = gaussian_filter(r.normal(0, 1, a.shape[:2]), s, mode="wrap")
        n = n / n.std() * k
        f = gaussian_filter(r.normal(0, 1, a.shape[:2]), 0.8, mode="wrap") * k * 0.5
        return Image.fromarray(np.clip(a + (n + f)[..., None], 0, 255).astype(np.uint8))

    out = {}

    def window(d, x, y, w, h, frame, glass, n=2, sill=True):
        d.rectangle((x - 3, y - 3, x + w + 3, y + h + 3), fill=(120, 118, 112))
        d.rectangle((x, y, x + w, y + h), fill=frame)
        p = (w - 3 * (n + 1)) / n
        for i in range(n):
            a = x + 3 + i * (p + 3)
            g = r.uniform(0.8, 1.25)
            c = tuple(int(v * g) for v in glass)
            d.rectangle((a, y + 3, a + p, y + h - 3), fill=c)
            d.polygon([(a, y + h * 0.45), (a + p, y + 3), (a, y + 3)], fill=tuple(int(v * 1.35) for v in c))
        if sill:
            d.rectangle((x - 6, y + h + 3, x + w + 6, y + h + 9), fill=(196, 193, 184))
            d.rectangle((x - 6, y + h + 10, x + w + 6, y + h + 12), fill=(142, 139, 130))

    # office: 16 x 7.2 m, four bays, two floors (repeats bay by bay in the game: u counts bays / 4)
    im = Image.new("RGB", (1024, 460), (208, 204, 194))
    d = ImageDraw.Draw(im)
    for f in range(2):
        for b in range(4):
            x, y = b * 256, f * 230
            window(d, x + 44, y + 58, 168, 108, (228, 228, 224), (52, 66, 74), 3)
            d.rectangle((x, y, x + 1, y + 230), fill=(188, 184, 174))
            r.random() < 0.5 and (
                d.rectangle((x + 214, y + 176, x + 250, y + 206), fill=(222, 222, 218)),
                d.ellipse((x + 220, y + 180, x + 244, y + 204), fill=(96, 98, 98)),
            )
        d.rectangle((0, f * 230, 1024, f * 230 + 9), fill=(176, 172, 162))
        d.rectangle((0, f * 230 + 10, 1024, f * 230 + 12), fill=(150, 146, 137))
    out["office"] = grime(im, 4)
    im = Image.new("RGB", (512, 340), (224, 219, 206))
    d = ImageDraw.Draw(im)  # house: 10 x 3.3 m, two bays
    window(d, 70, 92, 116, 118, (236, 235, 230), (44, 54, 60), 2)
    window(d, 338, 92, 92, 118, (236, 235, 230), (44, 54, 60), 2)
    d.rectangle((452, 214, 490, 246), fill=(214, 214, 210))
    d.ellipse((459, 218, 483, 242), fill=(100, 102, 102))
    d.rectangle((0, 0, 512, 5), fill=(188, 182, 168))
    out["house"] = grime(im, 2)
    im = Image.new("RGB", (512, 512), (198, 201, 200))
    a = np.asarray(im, float).copy()
    x = np.arange(512)
    a *= (1 - 0.10 * (np.sin(x / 512 * 2 * np.pi * 48) > 0.35) + 0.05 * (np.sin(x / 512 * 2 * np.pi * 48) < -0.6))[None, :, None]
    im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im)  # sheeted wall: 12 m x the wall's height
    for b in range(2):
        window(d, b * 256 + 22, 78, 212, 62, (170, 174, 174), (62, 78, 86), 4, False)
    d.rectangle((0, 0, 512, 12), fill=(150, 154, 154))
    d.rectangle((0, 470, 512, 512), fill=(168, 165, 156))
    out["shed"] = grime(im, 5)
    y, x = np.mgrid[0:512, 0:512].astype(float)  # pan tiles, 4 x 4 m, pale: the material gives the colour
    row, col = 512 / 12, 512 / 18
    v = 0.80 + 0.20 * np.abs(np.sin(np.pi * x / col)) ** 0.7
    t_ = (y % row) / row
    v *= 0.74 + 0.30 * t_**0.5
    v *= 1 + 0.07 * r.normal(0, 1, (12, 18))[(y // row).astype(int) % 12, (x // col).astype(int) % 18]
    out["tile"] = grime(Image.fromarray(np.clip(v[..., None] * [235, 235, 235], 0, 255).astype(np.uint8)), 7)
    v = 0.86 + 0.12 * np.sin(x / 512 * 2 * np.pi * 16) + 0.04 * (np.sin(x / 512 * 2 * np.pi * 16) > 0.92)
    v = np.where(np.abs(y - 256) < 2, v * 0.8, v)
    out["corr"] = grime(Image.fromarray(np.clip(v[..., None] * [232, 232, 232], 0, 255).astype(np.uint8)), 7, 30)  # ribbed sheet, 4 x 4 m
    im = Image.new("RGB", (512, 512), (126, 121, 113))
    d = ImageDraw.Draw(im)  # roofing felt in lengths, 12 x 12 m
    for k in range(12):
        g = r.uniform(0.93, 1.06)
        d.rectangle((k * 512 / 12, 0, (k + 1) * 512 / 12 - 2, 512), fill=tuple(int(c * g) for c in (130, 125, 117)))
    out["roof"] = grime(im, 9, 40)
    im = Image.new("RGB", (256, 256), (176, 180, 184))
    d = ImageDraw.Draw(im)
    d.rectangle((5, 5, 251, 251), fill=(16, 24, 46))  # one solar panel, 2 x 2 m
    for k in range(1, 6):
        d.line((5 + k * 41, 5, 5 + k * 41, 251), fill=(48, 62, 92), width=1)
        d.line((5, 5 + k * 41, 251, 5 + k * 41), fill=(48, 62, 92), width=1)
    d.rectangle((5, 126, 251, 130), fill=(120, 126, 134))
    out["solar"] = im
    im = Image.new("RGB", (256, 256), (186, 188, 188))
    d = ImageDraw.Draw(im)
    [d.rectangle((0, k * 16, 256, k * 16 + 3), fill=(150, 153, 153)) for k in range(16)]
    out["roller"] = im
    im = Image.new("RGB", (256, 256), (56, 68, 74))
    d = ImageDraw.Draw(im)
    d.rectangle((0, 0, 255, 255), outline=(206, 206, 202), width=12)
    d.rectangle((122, 0, 134, 256), fill=(206, 206, 202))
    d.rectangle((12, 52, 244, 60), fill=(206, 206, 202))
    d.rectangle((104, 130, 112, 170), fill=(230, 230, 228))
    d.rectangle((144, 130, 152, 170), fill=(230, 230, 228))
    out["door"] = im
    im = Image.new("RGB", (128, 128), (208, 209, 206))
    d = ImageDraw.Draw(im)
    [d.rectangle((8, 14 + k * 10, 120, 18 + k * 10), fill=(150, 152, 150)) for k in range(10)]
    out["unit"] = im
    im = Image.new("RGB", (128, 128), (208, 209, 206))
    d = ImageDraw.Draw(im)
    d.ellipse((14, 14, 114, 114), fill=(62, 64, 64))
    [d.ellipse((14 + k * 9, 14 + k * 9, 114 - k * 9, 114 - k * 9), outline=(150, 152, 150), width=1) for k in range(5)]
    out["fan"] = im
    return out


def materials(w, tx, conc, png, Image, ImageDraw):
    T = {k: tx(png(v)) for k, v in tex(Image, ImageDraw).items()}
    mt = w.material
    return {
        "hoffice": mt("Bld_Office_Wall", (0.95, 0.95, 0.95), 0.85, tex=T["office"]),
        "hhouse": mt("Bld_House_Wall", (0.95, 0.95, 0.95), 0.88, tex=T["house"]),
        "hshed": mt("Bld_Shed_Wall", (0.95, 0.95, 0.95), 0.7, tex=T["shed"]),
        "hrender": mt("Bld_Render", (0.64, 0.615, 0.55), 0.9),
        "hsheet": mt("Bld_Sheet", (0.57, 0.59, 0.585), 0.7),
        "hplinth": mt("Bld_Plinth", (0.45, 0.44, 0.42), 0.92, tex=conc),
        "hbrick": mt("Bld_Chimney", (0.42, 0.40, 0.37), 0.92, tex=conc),
        "hred": mt("Bld_Roof_Tile_Red", (0.62, 0.135, 0.075), 0.85, tex=T["tile"]),
        "hbrown": mt("Bld_Roof_Tile_Brown", (0.42, 0.28, 0.21), 0.88, tex=T["tile"]),
        "hgrey": mt("Bld_Roof_Tile_Grey", (0.27, 0.28, 0.29), 0.85, tex=T["tile"]),
        "hcorred": mt("Bld_Roof_Sheet_Red", (0.52, 0.12, 0.075), 0.65, tex=T["corr"]),
        "hcormaroon": mt("Bld_Roof_Sheet_Maroon", (0.20, 0.065, 0.06), 0.65, tex=T["corr"]),
        "hcorblue": mt("Bld_Roof_Sheet_Blue", (0.16, 0.34, 0.78), 0.6, tex=T["corr"]),
        "hcorcream": mt("Bld_Roof_Sheet_Cream", (0.80, 0.80, 0.72), 0.65, tex=T["corr"]),
        "hroof": mt("Bld_Roof_Felt", (0.92, 0.92, 0.92), 0.95, tex=T["roof"]),
        "hsolar": mt("Bld_Solar", (1, 1, 1), 0.18, tex=T["solar"]),
        "hroller": mt("Bld_Roller_Door", (0.85, 0.86, 0.86), 0.6, tex=T["roller"]),
        "hdoor": mt("Bld_Door", (0.95, 0.95, 0.95), 0.35, tex=T["door"]),
        "hunit": mt("Bld_Aircon", (0.92, 0.92, 0.92), 0.6, tex=T["unit"]),
        "hfan": mt("Bld_Aircon_Fan", (0.92, 0.92, 0.92), 0.6, tex=T["fan"]),
    }
