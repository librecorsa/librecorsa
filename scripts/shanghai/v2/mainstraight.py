"""The buildings of the main straight: stand A with its roof, the two roof bridges, the two round towers, the pit building,
the television masts. Called by buildings.py, in its local axes (x along the straight, y to the left of travel, z up, metres).

Sizes: one fit over seven photos from both sides of the track and the 2024 track walk (long edges and the bridges' own
points agree to a few pixels). The map has the high roofs about 7 m too near the pits: it was drawn from a picture in which
tall things lean. Shapes and colours: read by eye from the same pictures.
"""

import io
import numpy as np
from pathlib import Path
import pitbuilding as PB, standback as SB
from PIL import Image, ImageDraw

# ---- sizes ----------------------------------------------------------------------------------------------------------
XS, XE = -28.5, 372.6  # stand A's seats run on under both bridges
W16, W1, DEEP = 6.9, 338.2, 31.0  # the bridges' faces towards the stand's middle, and their depth
YC, HALF, ZTIP, ZTOP, ZBOT = 5.1, 69.4, 34.4, 40.95, 28.45  # a bridge's middle, half length, the height of its tips, crown and belly
BAY = 8.67  # columns along the stand
Y0, Z0, YL, ZL = 20.7, 3.25, 38.4, 12.45  # lower tier, front to back
YS, ZS0, ZS1 = 36.6, 14.40, 14.90  # the upper tier's front edge: underside, top
YU, ZU, YT, ZT = 37.9, 15.0, 54.0, 26.0  # upper tier, front to back
ROOF_IN = [
    (22.6, 39.55),
    (28.0, 38.45),
    (34.0, 37.2),
    (40.0, 35.95),
    (45.0, 34.85),
    (48.5, 34.0),
    (51.2, 33.2),
    (53.4, 32.4),
    (55.2, 31.65),
    (56.3, 31.2),
    (56.6, 31.05),
]  # the underside, front to back: straight, then round down over the columns; from T6 and T7 a row of openings as high as a third of the roof shows under it
ROOF_BACK = [(56.6, 31.05), (57.0, 31.05), (57.4, 31.6), (58.6, 32.0), (62.0, 32.2), (74.8, 32.2)]  # behind the lip it lifts again
ROOF_OUT = [(22.4, 40.75), (30.0, 39.9), (45.0, 37.9), (60.0, 35.6), (74.8, 33.0)]
TOWERS = ((-7.6, -42.6, 1), (353.0, -41.6, -1))
TR = 15.4
BOX_TO = 70.4  # the glazed boxes over the upper tier run from the T16 bridge to here


# ---- geometry -------------------------------------------------------------------------------------------------------
class G:
    """faces with their outside given, so nothing can be inside out; textures lie on the world (u along, v up), no seams between pieces"""

    def __init__(s, m):
        s.m = m

    def tri(s, key, P, out, UV):
        P = np.asarray(P, float)
        n = np.cross(P[1] - P[0], P[2] - P[0])
        l = np.linalg.norm(n)
        if l < 1e-9:
            return
        n /= l
        UV = np.asarray(UV, float)
        if n @ np.asarray(out, float) < 0:
            P, UV, n = P[::-1], UV[::-1], -n
        s.m.add(key, P, np.repeat(n[None], 3, 0), UV, [[0, 1, 2]])

    def quad(s, key, P, out, tile=4.0, uv=None):
        P = np.asarray(P, float)
        n = np.cross(P[1] - P[0], P[2] - P[0])
        n = n if np.linalg.norm(n) > 1e-9 else np.cross(P[2] - P[0], P[3] - P[0])
        n /= np.linalg.norm(n) + 1e-12
        UV = np.asarray(uv, float) if uv is not None else s.world(P, n, tile)
        if n @ np.asarray(out, float) < 0:
            P, UV, n = P[::-1], UV[::-1], -n
        s.m.add(key, P, np.repeat(n[None], 4, 0), UV, [[0, 1, 2], [0, 2, 3]])

    @staticmethod
    def world(P, n, tile):
        a = np.abs(n)
        if a[2] > 0.8:
            return np.c_[P[:, 0], P[:, 1]] / tile
        if a[1] >= a[0]:
            return (
                np.c_[P[:, 0], -np.hypot(P[:, 2], 0) * 1.0] / tile
                if a[2] < 0.35
                else np.c_[P[:, 0], -(P[:, 2] + P[:, 1] * np.sign(n[2] * n[1] + 1e-9) * -1.0)] / tile
            )
        return np.c_[P[:, 1], -P[:, 2]] / tile

    def box(s, key, x0, x1, y0, y1, z0, z1, tile=4.0, top=True, bottom=True, skip=()):
        x0, x1 = min(x0, x1), max(x0, x1)
        y0, y1 = min(y0, y1), max(y0, y1)
        if "y0" not in skip:
            s.quad(key, [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], (0, -1, 0), tile)
        if "y1" not in skip:
            s.quad(key, [(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)], (0, 1, 0), tile)
        if "x0" not in skip:
            s.quad(key, [(x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1)], (-1, 0, 0), tile)
        if "x1" not in skip:
            s.quad(key, [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)], (1, 0, 0), tile)
        if top:
            s.quad(key, [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], (0, 0, 1), tile)
        if bottom:
            s.quad(key, [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)], (0, 0, -1), tile)

    def sheet(s, key, xs, prof, out, tile=4.0, smooth=True, vt=None):
        """a profile [(y, z), ...] drawn along x; out = (y, z): roughly where its outside looks at the middle"""
        P = np.asarray(prof, float)
        xs = np.asarray(xs, float)
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(P, axis=0).T))]
        t = np.diff(P, axis=0)
        n = np.c_[t[:, 1], -t[:, 0]]
        n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
        if (n * np.asarray(out, float)).sum(1).mean() < 0:
            n = -n
        if not smooth:
            for i in range(len(P) - 1):
                for a, b in zip(xs[:-1], xs[1:]):
                    s.quad(
                        key,
                        [(a, *P[i]), (b, *P[i]), (b, *P[i + 1]), (a, *P[i + 1])],
                        (0, *n[i]),
                        tile,
                        [
                            (a / tile, d[i] / (vt or tile)),
                            (b / tile, d[i] / (vt or tile)),
                            (b / tile, d[i + 1] / (vt or tile)),
                            (a / tile, d[i + 1] / (vt or tile)),
                        ],
                    )
            return
        N = np.vstack([n[:1], (n[:-1] + n[1:]) / 2, n[-1:]])
        N /= np.linalg.norm(N, axis=1, keepdims=True)
        k, q = len(xs), len(P)
        V = np.stack(np.broadcast_arrays(xs[:, None], P[None, :, 0], P[None, :, 1]), -1).reshape(-1, 3)
        NN = np.stack(np.broadcast_arrays(np.zeros((k, 1)), N[None, :, 0], N[None, :, 1]), -1).reshape(-1, 3)
        UV = np.stack(np.broadcast_arrays(xs[:, None] / tile, d[None] / (vt or tile)), -1).reshape(-1, 2)
        i = np.arange(k * q).reshape(k, q)
        a, b, c, e = (g.ravel() for g in (i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]))
        F = np.r_[np.c_[a, b, c], np.c_[a, c, e]]
        f = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        F = F if f @ NN[F[0, 0]] > 0 else F[:, ::-1]
        s.m.add(key, V, NN, UV, F)

    def endcap(s, key, x, sx, ring, tile=4.0, uv=None):
        """a flat face across the straight, any outline [(y, z), ...]"""
        from shapely.geometry import Polygon
        from shapely import constrained_delaunay_triangles as cdt

        for t in cdt(Polygon(ring).buffer(0)).geoms:
            q = np.array(t.exterior.coords)[:3]
            s.tri(key, np.c_[np.full(3, x), q], (sx, 0, 0), (np.c_[q[:, 0], -q[:, 1]] / tile) if uv is None else uv(q))

    def plate(s, key, x, sx, poly, tile=4.0):
        """the same for a shapely area, its holes left open"""
        from shapely import constrained_delaunay_triangles as cdt

        for t in cdt(poly).geoms:
            q = np.array(t.exterior.coords)[:3]
            s.tri(key, np.c_[np.full(3, x), q], (sx, 0, 0), np.c_[q[:, 0], -q[:, 1]] / tile)

    def tube(s, key, A, B, r, n=8, tile=2.0, caps=False):
        A, B = np.asarray(A, float), np.asarray(B, float)
        d = B - A
        L = np.linalg.norm(d)
        d /= L
        u = np.cross(d, (0, 0, 1.0))
        u = u if np.linalg.norm(u) > 1e-6 else np.array([1.0, 0, 0])
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        a = np.linspace(0, 2 * np.pi, n + 1)
        N = np.outer(np.cos(a), u) + np.outer(np.sin(a), w)
        V = np.r_[A + N * r, B + N * r]
        k = n + 1
        UV = np.r_[np.c_[a * r / tile, 0 * a], np.c_[a * r / tile, 0 * a + L / tile]]
        F = []
        for i in range(n):
            F += [[i, k + i, k + i + 1], [i, k + i + 1, i + 1]]
        F = np.array(F)
        f = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        F = F if f @ N[0] > 0 else F[:, ::-1]
        s.m.add(key, V, np.r_[N, N], UV, F)
        if caps:
            for P, o in ((A, -d), (B, d)):
                for i in range(1, n - 1):
                    s.tri(key, [P + N[0] * r, P + N[i] * r, P + N[i + 1] * r], o, np.zeros((3, 2)))

    def bar(s, key, A, B, w=0.05, h=None):
        """a thin square bar between two points (four long sides)"""
        A, B = np.asarray(A, float), np.asarray(B, float)
        d = B - A
        d = d / np.linalg.norm(d)
        u = np.cross(d, (0, 0, 1.0))
        u = u if np.linalg.norm(u) > 1e-6 else np.array([1.0, 0, 0])
        u = u / np.linalg.norm(u) * w / 2
        v = np.cross(d, u / np.linalg.norm(u)) * (h or w) / 2
        c = [u + v, u - v, -u - v, -u + v]
        for i in range(4):
            p, q = c[i], c[(i + 1) % 4]
            s.quad(key, [A + p, B + p, B + q, A + q], p + q, 2.0)

    def rail(s, key, xs, y, z, h=1.05, step=2.0, mids=(0.35, 0.7), w=0.045):
        """a handrail along the straight, seen from both sides: flat bars, cheap"""
        x0, x1 = xs
        for zz in (*mids, h):
            s.quad(key, [(x0, y, z + zz - w), (x1, y, z + zz - w), (x1, y, z + zz), (x0, y, z + zz)], (0, -1, 0), 2.0)
            s.quad(key, [(x0, y, z + zz - w), (x1, y, z + zz - w), (x1, y, z + zz), (x0, y, z + zz)], (0, 1, 0), 2.0)
        n = max(1, int(round((x1 - x0) / step)))
        for x in np.linspace(x0, x1, n + 1):
            for o in (-1, 1):
                s.quad(key, [(x - w / 2, y, z), (x + w / 2, y, z), (x + w / 2, y, z + h), (x - w / 2, y, z + h)], (0, o, 0), 2.0)

    def kink(s, key, xs, y, z, h=1.15, step=1.15, w=0.06, lean=0.28):
        """the stand's own railing: dark posts, upright and then bent back, three rails"""
        x0, x1 = xs
        a, b, c = (y, z), (y, z + h * 0.72), (y + lean, z + h)
        for x in np.linspace(x0, x1, max(1, int(round((x1 - x0) / step))) + 1):
            for p, q in ((a, b), (b, c)):
                s.quad(key, [(x - w / 2, *p), (x + w / 2, *p), (x + w / 2, *q), (x - w / 2, *q)], (0, -1, 0.01), 2.0)
                for o in (-1, 1):
                    s.quad(
                        key,
                        [(x + o * w / 2, *p), (x + o * w / 2, p[0] + w, p[1]), (x + o * w / 2, q[0] + w, q[1]), (x + o * w / 2, *q)],
                        (o, 0, 0),
                        2.0,
                    )
        for t in (0.35, 0.70):
            s.quad(
                key,
                [(x0, y, z + h * t - 0.02), (x1, y, z + h * t - 0.02), (x1, y, z + h * t + 0.02), (x0, y, z + h * t + 0.02)],
                (0, -1, 0),
                2.0,
            )
        s.quad(key, [(x0, c[0], c[1] - 0.05), (x1, c[0], c[1] - 0.05), (x1, c[0], c[1]), (x0, c[0], c[1])], (0, -1, 0), 2.0)
        s.quad(key, [(x0, c[0], c[1]), (x1, c[0], c[1]), (x1, c[0] + 0.05, c[1]), (x0, c[0] + 0.05, c[1])], (0, 0, 1), 2.0)

    def slope_rail(s, key, x, prof, h=1.05, step=1.6, w=0.05):
        """a handrail across the straight that climbs with a stair: prof [(y, z), (y, z)]"""
        (ya, za), (yb, zb) = prof
        for zz in (h, h * 0.5):
            s.bar(key, (x, ya, za + zz), (x, yb, zb + zz), w)
        for t in np.linspace(0, 1, max(2, int(abs(yb - ya) / step) + 1)):
            y, z = ya + (yb - ya) * t, za + (zb - za) * t
            s.bar(key, (x, y, z), (x, y, z + h), w)


def kept(f):
    """a texture is drawn once and kept until its code or the artwork's changes (they take most of the build's time)"""
    import functools, hashlib, inspect
    import memo

    @functools.wraps(f)
    def g(*a):
        src = inspect.getsource(f) + repr(sorted(SEAT.items())) + repr(MIX) + (inspect.getsource(sign) if f.__name__ == "tex_sign" else "")
        src += "".join(Path(__file__).with_name(n).read_text() for n in ("board_themes.py", "brand_kit.py", "brand_words.json"))
        k = memo.DIR / ("tex_" + hashlib.md5((src + repr(a)).encode()).hexdigest() + ".png")
        if memo.ON and k.exists():
            return k.read_bytes()
        b = f(*a)
        memo.DIR.mkdir(parents=True, exist_ok=True)
        k.write_bytes(b)
        return b

    return g


# ---- textures (own work, seeded) --------------------------------------------------------------------------------------
def png(im):
    b = io.BytesIO()
    im.save(b, "PNG", optimize=True)
    return b.getvalue()


png_ = png


def _noise(r, n, e, m=None):
    m = m or n
    f = np.fft.fft2(r.normal(0, 1, (n, m)))
    k = np.hypot(np.fft.fftfreq(n)[:, None] * n, np.fft.fftfreq(m)[None] * m)
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-e))
    return (c - c.mean()) / c.std()


SEAT = {"w": (224, 219, 210), "y": (226, 184, 62), "m": (160, 104, 124), "o": (206, 128, 58), "r": (172, 62, 48), "g": (180, 172, 162)}
MIX = {"w": "wwwwwwywmg", "y": "yyyyywwmyg", "m": "mmmmwymmwy", "o": "yywymwoyrym"}


@kept
def tex_seats(mix, seed):
    """a row of moulded seats seen from the front (32 seats of 0.5 m = 16 m; v: 0.62 m), one colour a seat as in the real stand, gaps see-through"""
    r = np.random.default_rng(seed)
    w, h, n = 48, 64, 32
    im = Image.new("RGBA", (w * n, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for k in range(n):
        c = np.array(SEAT[MIX[mix][r.integers(len(MIX[mix]))]]) * r.uniform(0.90, 1.05)
        x = k * w
        f = lambda g: tuple(int(v) for v in np.clip(c * g, 0, 255)) + (255,)
        d.rounded_rectangle((x + 4, 2, x + w - 5, h - 1), 9, fill=f(0.80))
        d.rounded_rectangle((x + 7, 5, x + w - 8, 40), 7, fill=f(1.0))
        d.rectangle((x + 6, 43, x + w - 7, h - 1), fill=f(0.60))
    return png(im)


@kept
def tex_wall(seed=51, n=512):
    """the stand's front wall, a 6 x 3 m tile: grey concrete cast in boards, joints every 0.75 m and 3 m, rain streaks from the top"""
    r = np.random.default_rng(seed)
    v = 168 + 5 * _noise(r, n, 1.2)
    s = _noise(r, n, 0.6)[0]
    v = v - np.clip(s, 0, 3)[None] * 7 * np.linspace(1, 0.15, n)[:, None]
    for k in range(4):
        y = k * n // 4
        v[y : y + 3] -= 34
        v[y + 3 : y + 5] += 8
    for k in range(2):
        v[:, k * n // 2 : k * n // 2 + 3] -= 26
    return png(Image.fromarray(np.clip(np.stack([v, v * 0.995, v * 0.98], -1), 0, 255).astype(np.uint8)))


@kept
def tex_soffit(seed=52, n=1024):
    """the roof's underside, a 14.4 m tile: smooth pale metal, fine ribs along the straight, a joint every 14.4 m across it"""
    r = np.random.default_rng(seed)
    v = 206 + 3.0 * _noise(r, n, 1.4)
    y = np.arange(n)
    v += np.where(y % 32 < 2, -9, 0)[:, None]
    v += (r.normal(0, 1.6, n // 32).repeat(32))[:, None]
    v[:, :4] -= 26
    v[:, 4:7] += 8
    return png(Image.fromarray(np.clip(np.stack([v * 0.965, v * 0.99, v * 1.03], -1), 0, 255).astype(np.uint8)))


@kept
def tex_clad(seed=53, n=1024):
    """the bridges' faces, a 14.4 m tile: 12 x 12 aluminium panels, thin joints"""
    r = np.random.default_rng(seed)
    k = 12
    g = 1 + r.normal(0, 0.014, (k, k))
    v = 205 * np.kron(g, np.ones((n // k + 1, n // k + 1)))[:n, :n] + 2 * _noise(r, n, 1.2)
    c = np.arange(n) % (n / k)
    v[c < 2.2] -= 38
    v[:, c < 2.2] -= 30
    return png(Image.fromarray(np.clip(np.stack([v, v * 1.002, v * 1.008], -1), 0, 255).astype(np.uint8)))


@kept
def tex_belly(seed=54, n=1024):
    """the bridges' underside, a 14.4 m tile: satin metal in long sheets, slightly uneven"""
    r = np.random.default_rng(seed)
    g = 1 + r.normal(0, 0.012, (6, 12))
    v = 196 * np.kron(g, np.ones((n // 6 + 1, n // 12 + 1)))[:n, :n] + 4 * _noise(r, n, 1.5)
    a = np.arange(n)
    v[a % (n / 6) < 1.6] -= 14
    v[:, a % (n / 12) < 1.4] -= 9
    return png(Image.fromarray(np.clip(np.stack([v * 0.965, v * 0.99, v * 1.03], -1), 0, 255).astype(np.uint8)))


@kept
def tex_roof(seed=58, n=1024):
    """the roofs from above, a 14.4 m tile: metal panels 2.4 x 1.2 m, each a little lighter or darker, some weathered, thin joints"""
    r = np.random.default_rng(seed)
    g = 1 + r.normal(0, 0.012, (12, 6))
    g[r.random((12, 6)) < 0.10] *= 0.96
    v = 184 * np.kron(g, np.ones((n // 12 + 1, n // 6 + 1)))[:n, :n] + 5 * _noise(r, n, 1.4)
    a = np.arange(n)
    v[a % (n / 12) < 2] -= 30
    v[:, a % (n / 6) < 2] -= 30
    return png(Image.fromarray(np.clip(np.stack([v * 0.985, v, v * 0.99], -1), 0, 255).astype(np.uint8)))


@kept
def tex_tower(seed=55, dark=1.0, W_=1024, H=1024):
    """the towers' glass skin, 16.8 m round x 16.8 m up: panes 1.4 x 0.7 m that each mirror the sky a little differently, a greener row at every floor, the shade under each fin, a few vent windows ajar"""
    r = np.random.default_rng(seed)
    im = np.zeros((H, W_, 3))
    y = np.arange(H) / H * 16.8
    x = np.arange(W_) / W_ * 16.8
    st = (y / 0.7).astype(int)
    f = y % 4.2
    p = (x / 1.4).astype(int)
    glass = np.array([92, 103, 105.0])
    teal = np.array([118, 143, 140.0])
    q = r.choice([0.76, 0.87, 0.95, 1.0, 1.05, 1.11], (24, 12), p=[0.10, 0.14, 0.22, 0.26, 0.18, 0.10])
    t = q * np.repeat(r.uniform(0.94, 1.06, (4, 12)), 6, 0)
    g_ = r.uniform(-1, 1, (24, 12))
    row = (f[:, None] < 1.40)[
        ..., None
    ]  # (films from the air) mostly quiet grey-green panes, darker ones where a blind is down or a room lies behind, a paler green band two panes high at every floor
    k_ = t[st % 24][:, p][..., None]
    k_ = np.where(row, 1 + (k_ - 1) * 0.45, k_)
    im = (glass * (1 - row) + teal * row) * k_
    im[..., 0] -= 4 * g_[st % 24][:, p]
    im[..., 2] += 4 * g_[st % 24][:, p]
    im *= (1 + 0.03 * _noise(r, H, 1.3, W_))[..., None]
    im[:, (x % 1.4) < 0.045] *= 0.70
    sh = (y % 0.7) < 0.14
    im[sh] *= 0.74
    return png(Image.fromarray(np.clip(im * dark, 0, 255).astype(np.uint8)))


@kept
def tex_glass(cols, rows, base, frame, seed, W_=512, H=512, lit=0.0):
    """glazing: cols x rows panes, thin frames, a slow change of tone from pane to pane"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W_, H), frame)
    d = ImageDraw.Draw(im)
    cw, rh = W_ / cols, H / rows
    for i in range(cols):
        for j in range(rows):
            g = r.uniform(0.80, 1.18)
            c = tuple(int(min(255, v * g)) for v in base)
            d.rectangle((i * cw + 2, j * rh + 2, (i + 1) * cw - 2, (j + 1) * rh - 2), fill=c)
    return png(im)


@kept
def tex_gallery(seed=56):
    """the pit building's glazed storey, 32 x 3 m: dark panes of 2 m, the ceiling's light strip and the backs of people and screens behind them"""
    r = np.random.default_rng(seed)
    O_ = Image.new("RGB", (2048, 192))
    d = ImageDraw.Draw(O_)
    for y in range(192):
        v = 0.75 + 0.5 * (y < 26) + 0.18 * (1 - y / 192)
        d.line((0, y, 2047, y), fill=tuple(int(c * v) for c in (34, 46, 50)))
    for k in range(40):
        x = int(r.uniform(0, 2030))
        h = int(r.uniform(62, 96))
        g = r.uniform(0.6, 1.5)
        c = [(40, 44, 48), (62, 50, 46), (30, 52, 60), (88, 86, 82)][int(r.integers(4))]
        d.rounded_rectangle((x, 192 - h, x + int(r.uniform(14, 24)), 192), 6, fill=tuple(int(v * g) for v in c))
    for k in range(6):
        x = int(r.uniform(0, 1900))
        d.rectangle((x, 60, x + 86, 108), fill=(52, 92, 118))
    for k in range(16):
        d.rectangle((k * 128 - 2, 0, k * 128 + 2, 191), fill=(96, 104, 106))
        d.rectangle((k * 128 + 3, 0, k * 128 + 7, 191), fill=(18, 24, 26))
    d.rectangle((0, 0, 2047, 5), fill=(20, 22, 24))
    d.rectangle((0, 186, 2047, 191), fill=(120, 124, 122))
    return png(O_)


def tex_lattice(n=256):
    """one 1.2 m panel of a lattice mast: two legs, a cross brace, see-through between"""
    im = Image.new("RGBA", (n, n), (150, 156, 164, 0))
    d = ImageDraw.Draw(im)
    c = (188, 194, 202, 255)
    k = (140, 146, 154, 255)
    d.line((0, n, n, n // 2), fill=k, width=12)
    d.line((0, 0, n, n // 2), fill=k, width=12)
    d.rectangle((0, 0, 21, n), fill=c)
    d.rectangle((n - 22, 0, n, n), fill=c)
    d.rectangle((0, 0, n, 9), fill=k)
    return png(im)


def sign(W, H, BT):
    """the bridges' long sign in the colours of the real one: plum, a red field with the name, the city's name in red beside it"""
    a, b = W * 0.215, W * 0.555
    g = (
        BT.rect(0, 0, W, H, "#4C2A4E")
        + BT.rect(a, H * 0.13, b - a, H * 0.75, "#F0403A")
        + BT.word("sans", (a + b) / 2, H * 0.52, 0, "#F8F6F4", w=(b - a) * 0.80)[0]
    )
    g += BT.word("zh_sh", W * 0.665, H * 0.51, 0, "#E0382F", w=W * 0.165)[0]
    for k in range(1, 14):
        g += f'<rect x="0" y="{H * k / 14:.1f}" width="{W}" height="{max(1.0, H * 0.006):.1f}" fill="#2a1830" opacity="0.30"/>'
    return g


@kept
def tex_sign(brand):
    import brand_kit as BK, board_themes as BT

    BT.BADGE = BK.badge
    W, H = 3584, 512
    p = brand / "lc_wing_sign.png"
    BK.render(
        [
            (
                str(p),
                f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{BK.DEFS}{sign(W, H, BT)}</svg>',
            )
        ]
    )
    return png(Image.open(p).convert("RGB").resize((2048, 292), Image.LANCZOS))


@kept
def tex_band(brand):
    """the yellow bands along the pit building, 32 x 1.15 m: our name big and red, every 8 m"""
    return art(
        brand,
        "lc_pit_band",
        4096,
        148,
        (2048, 74),
        lambda BT, W, H: (
            BT.rect(0, 0, W, H, "#F2B705") + "".join(BT.word("sans", W * (k + 0.5) / 4, H * 0.50, H * 0.62, "#C8161D")[0] for k in range(4))
        ),
    )


@kept
def tex_plum(brand):
    """a banner on the stand's wall, 8 x 2.2 m, and the small boards beside it: red field with the name, plum field with the city's name"""

    def f(BT, W, H):
        a = W * 0.59
        return (
            BT.rect(0, 0, a + 1, H, "#DB342C")
            + BT.rect(a, 0, W - a, H, "#33192F")
            + BT.word("sans", a * 0.5, H * 0.5, 0, "#FAF7F5", w=a * 0.84)[0]
            + BT.word("zh_sh", a + (W - a) * 0.5, H * 0.5, H * 0.64, "#D2352C")[0]
        )

    return art(brand, "lc_red_plum", 2048, 564, (1024, 282), f)


@kept
def tex_clock(brand):
    """the face of the green arch over the pit exit, 6.1 x 1.75 m: a clock between two marks in gold"""

    def f(BT, W, H):
        import math

        c, q, R = W / 2, H * 0.52, H * 0.36
        g = BT.rect(0, 0, W, H, "#046A48")
        for x in (0.19, 0.81):
            g += BT.BADGE(W * x - H * 0.17, H * 0.16, H * 0.34) + BT.word("serif", W * x, H * 0.70, H * 0.17, "#E3C24A")[0]
        g += f'<circle cx="{c}" cy="{q}" r="{R}" fill="#B98B2C"/><circle cx="{c}" cy="{q}" r="{R * 0.88}" fill="#F5F4EE"/>'
        for k in range(12):
            a = math.radians(30 * k)
            g += f'<line x1="{c + R * 0.70 * math.sin(a):.1f}" y1="{q - R * 0.70 * math.cos(a):.1f}" x2="{c + R * 0.82 * math.sin(a):.1f}" y2="{q - R * 0.82 * math.cos(a):.1f}" stroke="#1C1C1C" stroke-width="{R * 0.06:.1f}"/>'
        for a, l, w in ((math.radians(305), 0.46, 0.09), (math.radians(60), 0.68, 0.06)):
            g += f'<line x1="{c}" y1="{q}" x2="{c + R * l * math.sin(a):.1f}" y2="{q - R * l * math.cos(a):.1f}" stroke="#1C1C1C" stroke-width="{R * w:.1f}" stroke-linecap="round"/>'
        return g

    return art(brand, "lc_clock_arch", 1784, 512, (1024, 294), f)


def art(brand, name, W, H, size, body):
    """our own artwork, drawn once and kept as a picture"""
    import brand_kit as BK, board_themes as BT

    BT.BADGE = BK.badge
    p = brand / f"{name}.png"
    BK.render(
        [
            (
                str(p),
                f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{BK.DEFS}{body(BT, W, H)}</svg>',
            )
        ]
    )
    return png(Image.open(p).convert("RGB").resize(size, Image.LANCZOS))


# ---- stand A ----------------------------------------------------------------------------------------------------------
def mix_at(x, k, up):
    """which colours prevail: the real stand has loose fields of white, yellow and plum that drift from row to row; the upper tier's back rows are orange"""
    v = np.sin(x / 33.0 + k * 0.16) + 0.75 * np.sin(x / 14.0 - k * 0.22 + 1.1) + 0.3 * np.sin(x / 6.1 + k * 0.6)
    if up:
        return "m" if v < -0.8 else "w" if v > 0.95 and k < 10 else "o"
    return "w" if v > 0.45 else "m" if v < -0.62 else "y"


def rows(g, x0, x1, y0, z0, n, dy, dz, k0=0, up=False, aisle=13.73, cut=()):
    """n rows of steps and seats, an aisle every 13.7 m; cut = [(x, width, first row)]: stair openings in the last rows"""
    na = max(1, int(round((x1 - x0) / aisle)))
    X = np.linspace(x0, x1, na + 1)
    u_ = "u" if up else ""
    for k in range(n):
        y, z = y0 + k * dy, z0 + k * dz
        spans = [(x0, x1)]
        for cx, cw, first in cut:
            if k >= first:
                spans = [q for a, b in spans for q in ((a, min(b, cx - cw / 2)), (max(a, cx + cw / 2), b)) if q[1] - q[0] > 0.05]
        for a, b in spans:
            g.quad("bconc" + u_, [(a, y, z - dz), (b, y, z - dz), (b, y, z), (a, y, z)], (0, -1, 0))
            g.quad("bconc" + u_, [(a, y, z), (b, y, z), (b, y + dy, z), (a, y + dy, z)], (0, 0, 1))
        ys = y + 0.44 * dy
        for a, b in zip(X[:-1], X[1:]):
            for p, q in spans:
                u, v = max(a + 0.62, p + 0.1), min(b - 0.62, q - 0.1)
                if v - u < 1.0:
                    continue
                mid = (u + v) / 2
                parts = [(u, mid), (mid, v)] if v - u > 7 else [(u, v)]
                for c, d in parts:
                    key = mix_at((c + d) / 2, k + k0, up)
                    o = ((k * 7 + int(c)) % 32) / 32
                    w = (d - c) / 16.0
                    g.quad(
                        f"seat_{key}{u_}",
                        [(c, ys, z + 0.12), (d, ys, z + 0.12), (d, ys + 0.12, z + 0.80), (c, ys + 0.12, z + 0.80)],
                        (0, -1, 0),
                        uv=[(o, 1), (o + w, 1), (o + w, 0), (o, 0)],
                    )
                    g.quad(
                        f"pan_{key}{u_}",
                        [(c, ys - 0.34, z + 0.42), (d, ys - 0.34, z + 0.42), (d, ys, z + 0.44), (c, ys, z + 0.44)],
                        (0, 0, 1),
                        uv=[(o, 0.60), (o + w, 0.60), (o + w, 0.10), (o, 0.10)],
                    )
    y1, z1 = y0 + n * dy, z0 + (n - 1) * dz
    for x in X[1:-1]:
        if any(abs(x - cx) < cw / 2 + 0.6 for cx, cw, _ in cut):
            continue
        for k in range(n):
            y, z = y0 + k * dy, z0 + k * dz
            g.quad(
                "bstair" + u_,
                [
                    (x - 0.55, y - 0.02, z - dz * 0.5),
                    (x + 0.55, y - 0.02, z - dz * 0.5),
                    (x + 0.55, y - 0.02, z + 0.02),
                    (x - 0.55, y - 0.02, z + 0.02),
                ],
                (0, -1, 0),
            )
            g.quad(
                "bstair" + u_,
                [(x - 0.55, y, z + 0.02), (x + 0.55, y, z + 0.02), (x + 0.55, y + dy * 0.5, z + 0.02), (x - 0.55, y + dy * 0.5, z + 0.02)],
                (0, 0, 1),
            )


def lens(y):
    """a bridge's top and bottom edge at y"""
    t = np.clip(np.abs((np.asarray(y, float) - YC) / HALF), 0, 1)
    return ZTIP + (ZTOP - ZTIP) * (1 - t**2.5), ZTIP - (ZTIP - ZBOT) * (1 - t**2.05)


def over(x, y):
    """what is above a point of the stand: the roof's underside, or a bridge's"""
    if W16 < x < W1:
        return float(np.interp(y, *np.array(ROOF_BACK if y > 56.6 else ROOF_IN).T))
    return float(lens(y)[1])


def stand(g, B):
    # the front wall: base, a coping, the railing with its kinked posts above the first row's feet
    ZW = 3.0
    Yw = 19.9
    g.quad(
        "bfrontwall",
        [(XS, Yw, -0.6), (XE + 5.4, Yw, -0.6), (XE + 5.4, Yw, ZW), (XS, Yw, ZW)],
        (0, -1, 0),
        uv=[(XS / 6, 1.2), ((XE + 5.4) / 6, 1.2), ((XE + 5.4) / 6, 0), (XS / 6, 0)],
    )
    g.box("bconc", XS, XE + 5.4, Yw - 0.12, Yw + 0.35, ZW, ZW + 0.18)
    g.quad("bconc", [(XS, Yw, ZW), (XE, Yw, ZW), (XE, Y0, ZW), (XS, Y0, ZW)], (0, 0, 1))
    g.kink("brailk", (XS, XE + 5.4), Yw + 0.1, ZW + 0.18, 1.2, 1.7)
    for x in np.arange(XS + 14.0, XE - 9.0, 31.0):
        g.box("bframe", x, x + 8.0, Yw - 0.07, Yw, 0.55, 2.75)
        g.quad(
            "bbanner",
            [(x, Yw - 0.08, 0.55), (x + 8.0, Yw - 0.08, 0.55), (x + 8.0, Yw - 0.08, 2.75), (x, Yw - 0.08, 2.75)],
            (0, -1, 0),
            uv=[(0, 1), (1, 1), (1, 0), (0, 0)],
        )
    # lower tier: 14 rows, a walkway with stair openings, 6 rows up to the lounge level
    n1, n2, wk = 14, 6, 1.7
    dy = (YL - Y0 - wk) / (n1 + n2)
    dz = (ZL - Z0 - 0.45) / (n1 + n2)
    holes = [(x, 3.6, n1 - 4) for x in np.arange(XS + 13.73 * 1.5, XE - 10, 13.73 * 2)]
    rows(g, XS, XE, Y0, Z0, n1, dy, dz, cut=holes)
    yw, zw = Y0 + n1 * dy, Z0 + n1 * dz - dz
    g.quad("bconc", [(XS, yw, zw), (XE, yw, zw), (XE, yw + wk, zw), (XS, yw + wk, zw)], (0, 0, 1))
    y2, z2 = yw + wk, zw + 0.45 + dz
    for cx, cw, first in holes:  # the openings the stairs come up through: a dark pit, its cheeks, a railing on three sides
        a, b, ya, za = cx - cw / 2, cx + cw / 2, Y0 + first * dy, Z0 + (first - 1) * dz
        g.quad("bdark", [(a, ya, za - 1.2), (b, ya, za - 1.2), (b, yw, za - 1.2), (a, yw, za - 1.2)], (0, 0, 1))
        g.quad("bconcd", [(a, yw, za - 1.2), (b, yw, za - 1.2), (b, yw, zw), (a, yw, zw)], (0, -1, 0))
        g.rail("brailk", (a, b), ya, za, 1.05, 0.9)
        for x, o in ((a, 1), (b, -1)):
            g.quad("bconcd", [(x, ya, za - 1.2), (x, yw, za - 1.2), (x, yw, zw), (x, ya, za)], (o, 0, 0))
            g.slope_rail("brailk", x, ((ya, za), (yw, zw)), 1.05, 0.9)
    g.quad("bconc", [(XS, y2, zw), (XE, y2, zw), (XE, y2, z2 - dz), (XS, y2, z2 - dz)], (0, -1, 0))
    g.rail("brailk", (XS, XE), y2 - 0.05, zw + 0.02, 0.95, 2.3, mids=(0.45,), w=0.05)
    rows(g, XS, XE, y2, z2, n2, dy, dz, k0=n1)
    # the lounge level under the upper tier: a pale glass balustrade, a dark recess, columns, a glazed wall
    yb, zb = YL, ZL
    g.quad("bconc", [(XS, yb, zb - 0.6), (XE, yb, zb - 0.6), (XE, yb, zb), (XS, yb, zb)], (0, -1, 0))
    g.quad(
        "bbalus",
        [(XS, yb + 0.1, zb), (XE, yb + 0.1, zb), (XE, yb + 0.1, zb + 0.95), (XS, yb + 0.1, zb + 0.95)],
        (0, -1, 0),
        uv=[(XS / 16, 1), (XE / 16, 1), (XE / 16, 0), (XS / 16, 0)],
    )
    g.quad("bshade", [(XS, yb, zb), (XE, yb, zb), (XE, 44.0, zb), (XS, 44.0, zb)], (0, 0, 1))
    g.quad(
        "blounge",
        [(XS, 43.0, zb), (XE, 43.0, zb), (XE, 43.0, zb + 5.6), (XS, 43.0, zb + 5.6)],
        (0, -1, 0),
        uv=[(XS / 16, 1), (XE / 16, 1), (XE / 16, 0), (XS / 16, 0)],
    )
    under = lambda y: ZS0 + (y - YS) * (ZT - 1.5 - ZS0) / (YT + 1.4 - YS)
    for x in np.arange(XS + 4.3, XE - 1, BAY):
        g.tube("bcold", (x, 41.6, zb), (x, 41.6, under(41.6) + 0.1), 0.3, 10)
    # the upper tier: a thin pale edge with a dense railing, 10 rows, a walkway, 9 rows, the raked underside
    g.quad("bedge", [(XS, YS, ZS0), (XE, YS, ZS0), (XE, YS, ZS1), (XS, YS, ZS1)], (0, -1, 0))
    g.quad("bconc", [(XS, YS, ZS1), (XE, YS, ZS1), (XE, YU, ZS1), (XS, YU, ZS1)], (0, 0, 1))
    g.kink("brailk", (XS, XE), YS + 0.12, ZS1, 1.15, 1.15)
    g.quad("bshade", [(XS, YS, ZS0), (XE, YS, ZS0), (XE, YT + 1.4, under(YT + 1.4)), (XS, YT + 1.4, under(YT + 1.4))], (0, 0, -1))
    a, b, wk2 = 10, 9, 1.5
    dy2 = (YT - YU - wk2) / (a + b)
    dz2 = (ZT - ZU - 0.4) / (a + b)
    hol2 = [(x, 3.4, a - 3) for x in np.arange(XS + 13.73 * 2.5, XE - 10, 13.73 * 2)]
    rows(g, XS, XE, YU, ZU, a, dy2, dz2, up=True, cut=hol2)
    ya, za = YU + a * dy2, ZU + (a - 1) * dz2
    g.quad("bconc", [(XS, ya, za), (XE, ya, za), (XE, ya + wk2, za), (XS, ya + wk2, za)], (0, 0, 1))
    yc, zc = ya + wk2, za + 0.4 + dz2
    g.quad("bconc", [(XS, yc, za), (XE, yc, za), (XE, yc, zc - dz2), (XS, yc, zc - dz2)], (0, -1, 0))
    g.rail("brailk", (XS, XE), ya - 0.05, za + 0.05, 0.95, 2.3, mids=(0.45,), w=0.05)
    rows(g, XS, XE, yc, zc, b, dy2, dz2, k0=a, up=True)
    for cx, cw, first in hol2:
        p, q, yy, zz = cx - cw / 2, cx + cw / 2, YU + first * dy2, ZU + (first - 1) * dz2
        g.quad("bdark", [(p, yy, zz - 1.0), (q, yy, zz - 1.0), (q, ya, zz - 1.0), (p, ya, zz - 1.0)], (0, 0, 1))
        g.quad("bconcd", [(p, ya, zz - 1.0), (q, ya, zz - 1.0), (q, ya, za), (p, ya, za)], (0, -1, 0))
        g.rail("brailk", (p, q), yy, zz, 1.0, 0.85)
        for x, o in ((p, 1), (q, -1)):
            g.quad("bconcd", [(x, yy, zz - 1.0), (x, ya, zz - 1.0), (x, ya, za), (x, yy, zz)], (o, 0, 0))
            g.slope_rail("brailk", x, ((yy, zz), (ya, za)), 1.0, 0.9)
    # behind the last row: a low wall, then the row of square columns with daylight between them; over the first part the glazed boxes
    g.quad("bconc", [(XS, YT, ZT - dz2 - 0.02), (XE, YT, ZT - dz2 - 0.02), (XE, YT, ZT + 0.75), (XS, YT, ZT + 0.75)], (0, -1, 0))
    g.quad("bconc", [(XS, YT, ZT + 0.75), (XE, YT, ZT + 0.75), (XE, YT + 0.3, ZT + 0.75), (XS, YT + 0.3, ZT + 0.75)], (0, 0, 1))
    g.quad("bconc", [(XS, YT + 0.3, ZT - 0.6), (XE, YT + 0.3, ZT - 0.6), (XE, YT + 0.3, ZT + 0.75), (XS, YT + 0.3, ZT + 0.75)], (0, 1, 0))
    for x in np.arange(XS + 4.3, XE - 1, BAY):
        if W16 < x < BOX_TO:
            continue
        g.box("bcol", x - 0.6, x + 0.6, YT + 0.35, YT + 2.10, ZT - 1.0, over(x, YT + 0.4) + 0.2, top=False, bottom=False)
    for zz in (1.35, 1.8, 2.25):
        g.quad(
            "bsteel",
            [(BOX_TO, YT + 1.2, ZT + zz), (XE, YT + 1.2, ZT + zz), (XE, YT + 1.2, ZT + zz + 0.06), (BOX_TO, YT + 1.2, ZT + zz + 0.06)],
            (0, -1, 0),
        )
    # the long glazed box over the first 65 m: a grey sill, the band of glass, a white fascia; its flat roof stands free under the stand's roof
    b0, b1, ya, yb = W16, BOX_TO, YT - 0.45, YT + 4.4
    z1, z2, z3 = ZT + 1.0, ZT + 2.95, ZT + 3.95
    g.sheet("bpanelp", np.linspace(b0, b1, 14), [(YT + 0.25, ZT + 0.6), (YT - 0.1, z1)], (-1, 0.2), 4.0)
    g.quad(
        "bboxglass",
        [(b0, YT - 0.1, z1), (b1, YT - 0.1, z1), (b1, ya, z2), (b0, ya, z2)],
        (0, -1, 0),
        uv=[(b0 / 12, 1), (b1 / 12, 1), (b1 / 12, 0), (b0 / 12, 0)],
    )
    g.box("bwroom", b0, b1 + 0.12, ya - 0.12, yb, z2, z3, 6.0)
    g.quad("bwroom", [(b1, YT + 0.2, ZT - 0.6), (b1, yb, ZT - 0.6), (b1, yb, z2), (b1, ya, z2)], (1, 0, 0), 4.0)
    g.quad("bwroom", [(b1, yb, ZT - 0.6), (b0, yb, ZT - 0.6), (b0, yb, z2), (b1, yb, z2)], (0, 1, 0), 6.0)
    for u in np.arange(b0 + 2.4, b1 - 2, 4.33):
        g.quad(
            "bdark",
            [(u + 1.9, yb + 0.02, ZT + 1.2), (u, yb + 0.02, ZT + 1.2), (u, yb + 0.02, ZT + 2.4), (u + 1.9, yb + 0.02, ZT + 2.4)],
            (0, 1, 0),
        )
    SB.back(g, B, over)
    for x, sx in ((XS, -1), (XE, 1)):
        stand_end(g, B, x, sx, under)


def stand_end(g, B, x, sx, under):
    """one end of the stand, open: both tiers' edges with their stairs, round columns, landings, a lounge box, the recessed walls, the stair towers"""
    low = lambda y: float(np.interp(y, [Y0, YL], [Z0 - 0.5, ZL - 0.2]))
    sl = 1.15
    o = lambda a: x + sx * a
    # the raking beams under the seats' ends (outer face, underside)
    A = [(19.9, 3.0), (19.9, 1.7), (22.0, 1.7), (YL, ZL - 2.0), (44.0, ZL - 2.0), (44.0, ZL), (YL, ZL), (Y0, Z0 - 0.3)]
    U = [
        (YS, ZS0),
        (YS, ZS1),
        (YU, ZS1),
        (YT, ZT),
        (YT, ZT + 0.75),
        (YT + 1.6, ZT + 0.75),
        (YT + 1.6, under(YT + 1.6)),
        (YS + 1.0, under(YS + 1.0) - 0.05),
    ]
    for ring in (A, U):
        g.endcap("bconc", o(0.0), sx, ring)
    g.quad("bunder", [(o(0), 22.0, 1.7), (o(-6), 22.0, 1.7), (o(-6), YL, ZL - 2.0), (o(0), YL, ZL - 2.0)], (0, 0, -1))
    g.quad("bunder", [(o(0), YL, ZL - 2.0), (o(-6), YL, ZL - 2.0), (o(-6), 44.0, ZL - 2.0), (o(0), 44.0, ZL - 2.0)], (0, 0, -1))
    # the stairs that run down the end of each tier, with their railings
    for (ya, za), (yb, zb) in (((19.9, 3.0), (YL, ZL)), ((YU, ZS1), (YT, ZT))):
        n = int((yb - ya) / 0.62)
        dy, dz = (yb - ya) / n, (zb - za) / n
        for k in range(n):
            y, z = ya + k * dy, za + (k + 1) * dz
            g.quad("bstair", [(o(0), y, z - dz), (o(1.5), y, z - dz), (o(1.5), y, z), (o(0), y, z)], (0, -1, 0))
            g.quad("bstair", [(o(0), y, z), (o(1.5), y, z), (o(1.5), y + dy, z), (o(0), y + dy, z)], (0, 0, 1))
        # the steps' own edge, stepped above and below as the precast pieces are (walk 1012 s), a slim beam in the shade behind it
        T_ = [q for k in range(n) for q in ((ya + k * dy, za + k * dz), (ya + k * dy, za + (k + 1) * dz))] + [(yb, zb)]
        D_ = [(y + 0.24, z - 0.30) for y, z in T_]
        g.endcap("bstair", o(1.5), sx, T_ + D_[::-1])
        for (y0, z0), (y1, z1) in zip(D_[:-1], D_[1:]):
            g.quad(
                "bunder",
                [(o(0), y0, z0), (o(1.5), y0, z0), (o(1.5), y1, z1), (o(0), y1, z1)],
                (0, 0, -1) if abs(z1 - z0) < 1e-6 else (0, 1, 0),
            )
        g.quad("bstair", [(o(0), *T_[-1]), (o(1.5), *T_[-1]), (o(1.5), *D_[-1]), (o(0), *D_[-1])], (0, 1, 0))
        g.quad(
            "bconcd",
            [(o(0.95), ya + 0.5, za - 0.95), (o(0.95), yb, zb - 1.25), (o(0.95), yb, zb - 0.45), (o(0.95), ya + 0.5, za - 0.15)],
            (sx, 0, 0),
        )
        g.quad(
            "bconcd",
            [(o(0.65), ya + 0.5, za - 0.95), (o(0.65), yb, zb - 1.25), (o(0.65), yb, zb - 0.45), (o(0.65), ya + 0.5, za - 0.15)],
            (-sx, 0, 0),
        )
        g.quad(
            "bconcd",
            [(o(0.65), ya + 0.5, za - 0.95), (o(0.95), ya + 0.5, za - 0.95), (o(0.95), yb, zb - 1.25), (o(0.65), yb, zb - 1.25)],
            (0, 0, -1),
        )
        g.quad(
            "bconcd",
            [
                (o(0.65), ya + 0.5, za - 0.95),
                (o(0.95), ya + 0.5, za - 0.95),
                (o(0.95), ya + 0.5, za - 0.15),
                (o(0.65), ya + 0.5, za - 0.15),
            ],
            (0, -1, 0),
        )
        for a in (0.05, 1.45):
            g.slope_rail("brailk", o(a), ((ya, za), (yb, zb)))
    # the recessed end wall in warm concrete, its floors, dark openings between
    r = o(-5.5)
    if sx > 0:
        end_t1(g, x, under)
        SB.end(g, B, x, sx, over)
        return
    g.endcap("bendwarm", r, sx, [(24.0, -0.6), (55.9, -0.6), (55.9, 26.0), (44.0, 18.2), (44.0, ZL), (YL, ZL - 1.9), (24.0, 3.0)])
    for y0, y1, z0, z1 in ((37.0, 41.0, 0.0, 4.4), (46.5, 50.0, 0.0, 4.6), (46.5, 51.0, 6.4, 10.2), (47.0, 52.0, 12.6, 16.4)):
        g.quad("bdark", [(r + sx * 0.03, y0, z0), (r + sx * 0.03, y1, z0), (r + sx * 0.03, y1, z1), (r + sx * 0.03, y0, z1)], (sx, 0, 0))
    for z, ya in ((4.2, 44.5), (10.9, 44.0), (20.95, 50.5)):
        a, b = sorted((o(-5.5), o(0.6)))
        g.box("bconc", a, b, ya, 58.5, z - 0.45, z)
        g.bar("brailw", (o(0.55), ya, z + 1.05), (o(0.55), 58.4, z + 1.05), 0.06)
        g.bar("brailw", (o(0.55), ya, z + 0.55), (o(0.55), 58.4, z + 0.55), 0.05)
        [g.bar("brailw", (o(0.55), y, z), (o(0.55), y, z + 1.05), 0.05) for y in np.arange(ya, 58.5, 1.4)]
    for y, zt, rad in ((35.0, low(35.0) - 1.3, 0.5), (44.7, ZL - 1.0, 0.55), (52.0, under(52.0) + 0.1, 0.62), (55.3, 25.7, 0.72)):
        g.tube("bcol", (o(-0.6), y, -0.6), (o(-0.6), y, zt), rad, 14)
    a, b = sorted((o(-3.2), o(0.9)))
    g.box("bboxglass2", a, b, 43.9, 51.0, ZL - 0.65, ZL + 3.6, tile=6.0)
    g.box("bconc", a - 0.1, b + 0.1, 43.8, 51.1, ZL - 0.95, ZL - 0.65)  # the glazed lounge at the corner
    SB.end(g, B, x, sx, over)


def end_t1(g, x, under):
    """the end towards T1 (films from the air 2018 and 2024): slim columns before a cool concrete wall set back under the seats, the ground floor open and dark from end to end, a row of bars on the floor over it, dark bays higher up, a glazed box hung on the corner of the lower tier, a tall white screen beside it"""
    from shapely.geometry import Polygon, box

    r = x - 5.5
    low = lambda y: float(np.interp(y, [22.0, YL], [1.7, ZL - 2.0]))
    wall = Polygon([(23.0, -0.6), (57.0, -0.6), (57.0, 26.4), (44.0, 18.2), (44.0, ZL - 1.5), (YL, ZL - 1.5), (23.0, 2.4)])
    beam = Polygon([(23.6, -9), (57, -9), (57, 25.6), (44.0, 17.4), (44.0, ZL - 2.35), (YL, ZL - 2.35), (23.6, low(23.6) - 0.35)])
    bays = [
        (box(23.6, -0.6, 43.8, 3.72), 7.0),
        (box(45.6, -0.6, 51.2, 3.60), 7.0),
        (box(52.8, -0.6, 56.8, 3.60), 7.0),
        (box(26.0, 4.02, 43.8, 6.02), 3.4),
        (box(45.6, 8.35, 51.2, 10.60), 3.0),
        (box(52.8, 6.55, 56.8, 9.25), 3.0),
        (box(52.8, 11.05, 56.8, 20.4), 4.2),
        (box(46.2, 16.6, 51.2, 19.6), 3.0),
    ]
    bays = [(b.intersection(beam), d) for b, d in bays]
    for b, _ in bays:
        wall = wall.difference(b)
    g.plate("bendcool", r, 1, wall)
    for b, d in bays:  # each a room: its back in the dark, floor, ceiling and sides
        c = np.array(b.exterior.coords)
        m = np.array(b.centroid.coords[0])
        g.plate("bshade", r - d, 1, b)
        for p, q in zip(c[:-1], c[1:]):
            n = m - (p + q) / 2
            g.quad("bconcd" if abs(q[1] - p[1]) > 1e-6 or n[1] > 0 else "bcold", [(r, *p), (r, *q), (r - d, *q), (r - d, *p)], (0, *n))
    # slab edges, a hand proud of the wall
    for y0, y1, z0, z1 in ((23.6, 57.0, 3.72, 4.02), (28.8, 44.0, 6.02, 6.36), (45.2, 51.6, 7.0, 8.35)):
        g.box("bconc", r - 0.1, r + 0.28, y0, y1, z0, z1)
    for y in np.arange(26.3, 43.8, 0.62):
        g.bar("brailw", (r + 0.10, y, 4.02), (r + 0.10, y, min(5.25, low(y) - 0.35)), 0.055)
    g.bar("brailw", (r + 0.10, 27.4, 5.22), (r + 0.10, 43.8, 5.22), 0.06)
    for z in (6.60, 7.10, 7.62):
        g.bar("brailw", (r + 0.10, 52.8, z), (r + 0.10, 56.8, z), 0.055)
    for y in np.linspace(52.85, 56.75, 5):
        g.bar("brailw", (r + 0.10, y, 6.55), (r + 0.10, y, 7.62), 0.055)
    # the landings that reach out to the columns: beside the glazed box and at the top
    for z, ya in ((10.9, 51.0), (20.95, 51.2)):
        g.box("bconc", r, x - 0.3, ya, 57.2, z - 0.40, z)
        if z > 15:
            [g.bar("brailw", (x - 0.36, ya, z + h), (x - 0.36, 57.2, z + h), 0.055) for h in (0.55, 1.05)]
            [g.bar("brailw", (x - 0.36, y, z), (x - 0.36, y, z + 1.05), 0.055) for y in np.linspace(ya + 0.05, 57.15, 6)]
    for y in np.linspace(52.75, 57.0, 5):
        g.bar("bcfr", (x - 0.42, y, 10.9), (x - 0.42, y, 14.15), 0.13)
    for z in (10.98, 12.05, 14.10):
        g.bar("bcfr", (x - 0.42, 52.7, z), (x - 0.42, 57.05, z), 0.13)
    # doors, a kiosk and stored crates in the dark of the ground floor
    for y0, y1, z1, k in ((26.4, 28.0, 2.1, "bcold"), (31.0, 34.2, 2.5, "bconcd"), (38.6, 41.6, 2.6, "bcold"), (46.6, 48.2, 2.2, "bconcd")):
        g.quad(k, [(r - 6.96, y0, -0.4), (r - 6.96, y1, -0.4), (r - 6.96, y1, z1), (r - 6.96, y0, z1)], (1, 0, 0))
    g.box("bconcd", r - 4.6, r - 3.0, 36.2, 38.0, -0.4, 1.1)
    g.box("bcold", r - 5.4, r - 3.6, 49.0, 50.8, -0.4, 1.5)
    # the columns, slim and pale, from the ground to what they carry
    for y, zt, rad in ((22.2, 1.9, 0.55), (34.6, low(34.6) + 0.05, 0.42), (44.7, ZL - 0.9, 0.46), (52.0, under(52.0) + 0.1, 0.50)):
        g.tube("bcol", (x - 0.6, y, -0.6), (x - 0.6, y, zt), rad, 14)
    g.box("bboxglass2", x - 3.2, x + 0.9, 43.9, 51.0, ZL - 0.65, ZL + 3.6, tile=6.0)
    g.box("bconc", x - 3.3, x + 1.0, 43.8, 51.1, ZL - 0.95, ZL - 0.65)
    g.box("bconc", x - 3.3, x + 1.0, 43.8, 51.1, ZL + 3.6, ZL + 3.78)  # the glazed lounge at the corner


def roof(g):
    """the stand's roof: a wedge with a round nose over the front rows, its underside running straight back and round into the columns; round coloured lights, loudspeakers on rods"""
    xs = np.linspace(W16 - 0.3, W1 + 0.3, 24)
    a = np.radians(np.linspace(-62, 118, 11))
    nose = [(22.45 - 0.62 * np.cos(q), 40.14 + 0.62 * np.sin(q)) for q in a]
    g.sheet("bsoffit", xs, ROOF_IN, (0, -1), 14.4)
    g.sheet("bnose", xs, [ROOF_IN[0], *nose, ROOF_OUT[0]], (-1, 0), 2.4)
    g.sheet("broofp", xs, ROOF_OUT, (0, 1), 14.4)
    g.sheet("bsoffit", xs, ROOF_BACK, (0, -1), 14.4)
    g.quad("bnose", [(xs[0], 74.8, 32.2), (xs[-1], 74.8, 32.2), (xs[-1], 74.8, 33.0), (xs[0], 74.8, 33.0)], (0, 1, 0), 12.0)
    top_ = lambda y: float(np.interp(y, *np.array(ROOF_OUT).T)) + 0.035
    for y in (52.0,):
        g.quad(
            "bgap",
            [
                (xs[0], y - 0.16, top_(y - 0.16)),
                (xs[-1], y - 0.16, top_(y - 0.16)),
                (xs[-1], y + 0.16, top_(y + 0.16)),
                (xs[0], y + 0.16, top_(y + 0.16)),
            ],
            (0, 0, 1),
        )  # the joints on top
    for x, o in ((W16 - 0.3, -1), (W1 + 0.3, 1)):
        g.endcap("bsoffit", x, o, [*ROOF_IN, *ROOF_BACK[1:], (74.8, 33.0), *ROOF_OUT[::-1][1:]])
    for x in (SB.MID - 42.0, SB.MID + 42.0):
        g.sheet("bgap", [x - 0.12, x + 0.12], [(y, z + 0.03) for y, z in ROOF_OUT], (0, 1), 4.0)
    Y, Z = np.array(ROOF_IN).T
    bot = lambda y: np.interp(y, Y, Z)
    top = lambda y: np.interp(y, *np.array(ROOF_OUT).T)
    r = np.random.default_rng(5)
    th = np.linspace(0, 2 * np.pi, 25)
    pts = []
    for R in [1.6] * 12 + [1.05] * 15 + [0.55] * 22:  # three sizes, spread without a pattern
        q = np.c_[r.uniform(W16 + 5, W1 - 5, 70), r.uniform(25.5, 47.0, 70)]
        d_ = np.min([np.hypot(q[:, 0] - x, (q[:, 1] - y) * 1.6) - c for x, y, c in pts] or [np.zeros(70)], axis=0)
        i = int(np.argmax(d_))
        pts.append((q[i, 0], q[i, 1], R))
    for k, (cx, cy, R) in enumerate(
        pts
    ):  # each a round shaft with a coloured lining: from below a dark ring, the colour, a paler moon where the sky falls on the lining
        c = "disc%d" % (0, 1, 2, 0, 1)[k % 5]
        px, py = cx + R * np.cos(th[:-1]), cy + R * np.sin(th[:-1])
        m_ = len(px)
        fan = [[0, i, i + 1] for i in range(1, m_ - 1)]
        dn = [[0, 0, -1]] * m_

        def disc(key, x, y, z):
            P = np.c_[x, y, z][::-1]
            g.m.add(key, P, dn, np.zeros((m_, 2)), fan)

        disc("bgap", cx + (R + 0.07) * np.cos(th[:-1]), cy + (R + 0.07) * np.sin(th[:-1]), bot(cy + (R + 0.07) * np.sin(th[:-1])) - 0.03)
        disc(c, px, py, bot(py) - 0.05)
        t = np.linspace(0.15 * np.pi, 0.85 * np.pi, 13)
        a = np.c_[cx + 0.97 * R * np.cos(t), cy + 0.97 * R * np.sin(t)]
        b = np.c_[cx + 0.92 * R * np.cos(t), cy + 0.97 * R * (np.sin(t) * 0.35 + 0.29)]
        for i in range(12):
            P = [
                (*a[i], bot(a[i, 1]) - 0.07),
                (*a[i + 1], bot(a[i + 1, 1]) - 0.07),
                (*b[i + 1], bot(b[i + 1, 1]) - 0.07),
                (*b[i], bot(b[i, 1]) - 0.07),
            ]
            g.quad(c + "t", P, (0, 0, -1), uv=np.zeros((4, 2)))
        g.m.add("bdark", np.c_[px, py, top(py) + 0.05], [[0, 0, 1]] * m_, np.zeros((m_, 2)), fan)
    for k, x in enumerate(np.linspace(W16 + 9, W1 - 9, 17)):  # and a few in the part behind the columns
        cx, cy, R = x + 3.0 * np.sin(k * 2.4), 63.5 + 5.5 * np.sin(k * 1.7), (1.5, 0.8, 0.5)[k % 3]
        px, py = cx + R * np.cos(th[:-1]), cy + R * np.sin(th[:-1])
        m_ = len(px)
        fan = [[0, i, i + 1] for i in range(1, m_ - 1)]
        zb_ = np.interp(py, *np.array(ROOF_BACK[2:]).T)
        g.m.add("disc%d" % (k % 3), np.c_[px, py, zb_ - 0.04][::-1], [[0, 0, -1]] * m_, np.zeros((m_, 2)), fan)
        g.m.add("bdark", np.c_[px, py, top(py) + 0.05], [[0, 0, 1]] * m_, np.zeros((m_, 2)), fan)
    for x in np.arange(W16 + 11.0, W1 - 6, 17.3):
        speaker(g, x, 27.0, float(bot(27.0)))


def speaker(g, x, y, z):
    """a curved row of loudspeakers hung from the roof, aimed down at the seats"""
    for a in (-0.35, 0.35):
        g.bar("btruss", (x + a, y, z), (x + a, y, z - 1.25), 0.04)
    for k in range(5):
        a = np.radians(8 + 13 * k)
        c = np.array([y + 0.10 * k * k * 0.5 - 0.1, z - 1.3 - 0.34 * k])
        u = np.array([np.cos(a), -np.sin(a)]) * 0.42
        v = np.array([np.sin(a), np.cos(a)]) * 0.18
        q = [c - u - v, c + u - v, c + u + v, c - u + v]
        [
            g.quad(
                "btruss",
                [(x - 0.55, *q[i]), (x + 0.55, *q[i]), (x + 0.55, *q[(i + 1) % 4]), (x - 0.55, *q[(i + 1) % 4])],
                (0, *(q[i] + q[(i + 1) % 4] - 2 * c)),
            )
            for i in range(4)
        ]
        [g.endcap("btruss", x + sx * 0.55, sx, q) for sx in (-1, 1)]


def bridge(g, xa, xb):
    """a roof bridge: a lens 139 m long and 31 m deep; two clad faces, each with the long sign and two drop-shaped openings, a pale rim along both edges"""
    y = YC + HALF * np.sin(np.linspace(-np.pi / 2, np.pi / 2, 73))
    zt, zb = lens(y)
    xs = np.linspace(xa, xb, 4)
    g.sheet("broofp", xs, np.c_[y, zt], (0, 1), 14.4)
    for yj in (-48.0, -25.0, 24.0, 50.0):
        z_ = [float(lens(v)[0]) + 0.05 for v in (yj - 0.14, yj + 0.14)]
        g.quad("bgap", [(xa, yj - 0.14, z_[0]), (xb, yj - 0.14, z_[0]), (xb, yj + 0.14, z_[1]), (xa, yj + 0.14, z_[1])], (0, 0, 1))
    g.sheet("bbelly", xs, np.c_[y, zb], (0, -1), 14.4)
    from shapely.geometry import LineString, Polygon
    from shapely.affinity import scale, translate

    drop = Polygon([(34.9, -1.35), (34.9, 1.95), (46.4, 0.95), (46.4, 0.05)]).buffer(-0.45).buffer(0.45, quad_segs=8).simplify(0.01)
    put = lambda P, sg: translate(scale(P, sg, 1, origin=(0, 0)), YC, ZTIP)
    DR = [put(drop, sg) for sg in (-1, 1)]
    PAD = [put(drop.buffer(1.15, quad_segs=8).simplify(0.01), sg) for sg in (-1, 1)]
    for x, sx in ((xa, -1), (xb, 1)):
        face = Polygon(np.r_[np.c_[y, zb], np.c_[y, zt][::-1][1:-1]])
        g.plate("bclad", x, sx, face.difference(PAD[0]).difference(PAD[1]), 14.4)
        # the rims: a round pale edge standing out along the top and the bottom, a shadow gap behind the top one
        for z, s_, w, h in ((zt, 1, 0.75, 0.55), (zb, -1, 0.55, 0.42)):
            tz = np.gradient(z, y)
            nrm = np.c_[-tz, np.ones(73)] / np.hypot(tz, 1)[:, None] * s_
            a = np.radians(np.linspace(-90, 90, 7))
            R = []
            for q in a:
                R.append(
                    np.c_[
                        np.full(73, x + sx * (w - h / 2 + np.cos(q) * h / 2)),
                        y + nrm[:, 0] * (np.sin(q) * h / 2),
                        z + nrm[:, 1] * (np.sin(q) * h / 2),
                    ]
                )
            R = np.stack(
                [
                    np.c_[np.full(73, x), y - nrm[:, 0] * h / 2, z - nrm[:, 1] * h / 2],
                    *R,
                    np.c_[np.full(73, x), y + nrm[:, 0] * h / 2, z + nrm[:, 1] * h / 2],
                ],
                1,
            )
            N = np.gradient(R, axis=0)
            N = np.cross(N, np.gradient(R, axis=1))
            N /= np.linalg.norm(N, axis=2, keepdims=True) + 1e-9
            N = N if N[36, 4] @ (sx, 0, 0) > 0 else -N
            k, q = R.shape[:2]
            j = np.arange(k * q).reshape(k, q)
            a_, b_, c_, d_ = (v.ravel() for v in (j[:-1, :-1], j[1:, :-1], j[1:, 1:], j[:-1, 1:]))
            F = np.r_[np.c_[a_, b_, c_], np.c_[a_, c_, d_]]
            V = R.reshape(-1, 3)
            m0 = F[len(F) // 4]
            f = np.cross(V[m0[1]] - V[m0[0]], V[m0[2]] - V[m0[0]])
            F = F if f @ N.reshape(-1, 3)[m0[0]] > 0 else F[:, ::-1]
            g.m.add("brim2", V, N.reshape(-1, 3), np.zeros((k * q, 2)), F)
        t = np.linspace(-0.93, 0.93, 62)
        yy = YC + HALF * t
        zz = lens(yy)[0] - 0.62
        for p in range(0, 61):
            g.quad(
                "bgap",
                [
                    (x + sx * 0.03, yy[p], zz[p] - 0.16),
                    (x + sx * 0.03, yy[p] + 0.9, np.interp(yy[p] + 0.9, yy, zz) - 0.16),
                    (x + sx * 0.03, yy[p] + 0.9, np.interp(yy[p] + 0.9, yy, zz) + 0.1),
                    (x + sx * 0.03, yy[p], zz[p] + 0.1),
                ],
                (sx, 0, 0),
            )
        # the sign: 61.6 m, full round ends, its long edges bowed like the bridge
        L_, hh = 30.8, 4.35
        q = np.linspace(0, 2 * np.pi, 121)[:-1]
        c, s_ = np.cos(q), np.sin(q)
        r_ = 4.1
        py = np.sign(c) * (L_ - r_) * np.clip(np.abs(c) * 6, 0, 1) + r_ * c * np.clip((np.abs(c) - 0.0), 0, 1)
        u = np.linspace(-1, 1, 41)
        up = [(L_ - r_) * v for v in u]
        bow = lambda v: 0.55 * (1 - (v / L_) ** 2)
        arc = [((L_ - r_) + r_ * np.cos(w), r_ * np.sin(w)) for w in np.linspace(np.pi / 2, -np.pi / 2, 15)]
        ring = (
            [(v, r_ - 0.05 + bow(v)) for v in up]
            + [(a, b + np.sign(b) * bow(a) * min(1, abs(b) / r_)) for a, b in arc[1:-1]]
            + [(v, -r_ + 0.05 - bow(v) * 0.6) for v in up[::-1]]
            + [(-a, b + np.sign(b) * bow(a) * min(1, abs(b) / r_)) for a, b in arc[1:-1][::-1]]
        )
        ring = np.array(ring)
        for off, key, k in ((0.05, "bopen_rim", 1.0), (0.09, "bsign", 0.985)):
            Q = np.c_[YC + ring[:, 0] * (k if key != "bsign" else 0.995), ZTIP + 0.15 + ring[:, 1] * (1.0 if key != "bsign" else 0.965)]
            # seen from outside the words run left to right: the viewer's right is +y on the face that looks to -x, and -y on the other
            g.endcap(
                key,
                x + sx * off,
                sx,
                Q,
                uv=(lambda t_: np.c_[0.5 - sx * -1 * (t_[:, 0] - YC) / (2 * L_) * 1.0, 0.5 - (t_[:, 1] - ZTIP - 0.15) / (2 * (r_ + 0.5))])
                if key == "bsign"
                else None,
            )
        # the drops (walk 1012-1024 s): a smooth pad with a thin joint round it, in it a white pocket, round towards the middle and narrowing to the tip
        for d_, pad in zip(DR, PAD):
            g.plate("bgap", x, sx, pad.difference(pad.buffer(-0.07)))
            g.plate("bwpad", x, sx, pad.buffer(-0.07).difference(d_))
            dp = 1.3
            c = np.array(d_.exterior.coords)
            m = np.array(d_.centroid.coords[0])
            for p, q in zip(c[:-1], c[1:]):
                g.quad("bwpad", [(x, *p), (x, *q), (x - sx * dp, *q), (x - sx * dp, *p)], (0, *(m - (p + q) / 2)), 14.4)
            if xa < 0 and sx < 0:
                g.plate("bwback", x - sx * dp, sx, d_)
                continue
            g.plate("bwdark", x - sx * dp, sx, d_)
            y0_, _, y1_, _ = d_.bounds
            X_ = (
                x - sx * 0.75
            )  # the other three faces: dark glass, the steel frame of the bridge seen in front of it (films from the air 2018, 2024)

            def cut_(v):
                l = d_.intersection(LineString([(v, ZTIP - 9), (v, ZTIP + 9)]))
                return l.bounds[1], l.bounds[3]

            V_ = np.linspace(y0_ + 0.9, y1_ - 0.9, 6)
            H_ = [cut_(v) for v in V_]
            [g.bar("bwlat", (X_, v, z0 - 0.05), (X_, v, z1 + 0.05), 0.16) for v, (z0, z1) in zip(V_, H_)]
            [g.bar("bwlat", (X_, V_[i], H_[i][i % 2]), (X_, V_[i + 1], H_[i + 1][(i + 1) % 2]), 0.13) for i in range(5)]
    g.box("bblk", xa + 3.2, xa + 4.0, 7.6, 8.5, float(lens(8.0)[1]) - 0.62, float(lens(8.0)[1]) + 0.05)  # a loudspeaker under the belly


def tower(g, cx, cy, sx):
    """a round glass tower (walk 1012-1030 s): one skin of blue-grey glass all the way round, a thin pale fin every 0.7 m that stands out a hand's width, glass doors at the foot; a terrace with a rail, on it a smaller storey, a little off the middle,
    glass below and a dark band of louvres above it, and the square stair core that goes up into the bridge on the side away from the track"""

    def arc(key, r, a0, a1, z0, z1, n, inside=False, dy=0.0):
        a = np.radians(np.linspace(a0, a1, n))
        d = np.c_[np.cos(a) * sx, np.sin(a)]
        z1 = np.full(n, z1) if np.ndim(z1) == 0 else z1
        V = np.r_[np.c_[cx + r * d[:, 0], cy + dy + r * d[:, 1], np.full(n, z0)], np.c_[cx + r * d[:, 0], cy + dy + r * d[:, 1], z1]]
        N = np.c_[d, 0 * a] * (-1 if inside else 1)
        u = a * r / 16.8
        UV = np.r_[np.c_[u, np.full(n, -z0 / 16.8)], np.c_[u, -z1 / 16.8]]
        F = np.array([f for i in range(n - 1) for f in ((i, i + 1, n + i + 1), (i, n + i + 1, n + i))])
        f = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        F = F if f @ N[0] > 0 else F[:, ::-1]
        g.m.add(key, V, np.r_[N, N], UV, F)

    def ledge(key, r0, r1, a0, a1, z, n, up=1):
        a = np.radians(np.linspace(a0, a1, n))
        d = np.c_[np.cos(a) * sx, np.sin(a)]
        V = np.r_[np.c_[cx + r0 * d[:, 0], cy + r0 * d[:, 1], np.full(n, z)], np.c_[cx + r1 * d[:, 0], cy + r1 * d[:, 1], np.full(n, z)]]
        F = np.array([f for i in range(n - 1) for f in ((i, i + 1, n + i + 1), (i, n + i + 1, n + i))])
        f = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        F = F if f[2] * up > 0 else F[:, ::-1]
        g.m.add(key, V, [[0, 0, up]] * (2 * n), V[:, :2] / 4, F)

    R, ZB, ZD = TR, 0.35, 26.4
    arc("btowerg", R, 0, 360, ZB, ZD, 73)
    arc("bconc", R + 0.35, 0, 360, -0.6, ZB, 57)
    ledge("bconc", R - 0.2, R + 0.35, 0, 360, ZB, 57)
    ledge("bconc", 0.1, R + 0.12, 0, 360, ZD, 57)
    arc("bframe", R + 0.12, 0, 360, ZD - 0.22, ZD, 57)  # the terrace
    r2, dy = R - 3.7, 0.7
    a = np.radians(np.linspace(0, 360, 49))
    zu = lens(cy + dy + r2 * np.sin(a))[1] + 0.12
    k = float(zu.min()) - 1.55
    arc("btopg", r2, 0, 360, ZD, k, 49, dy=dy)
    arc("bcapd", r2 + 0.06, 0, 360, k, zu, 49, dy=dy)  # the storey on it: glass, then louvres up to the belly
    for z in np.arange(ZD + 0.7, k - 0.2, 0.7):
        arc("bfin", r2 + 0.10, 0, 360, z - 0.03, z + 0.03, 49, dy=dy)
    q0, q1 = cy - R + 0.05, cy - R + 3.9
    x0, x1 = cx - 2.7, cx + 2.7
    zc = lambda y: float(lens(y)[1]) + 0.1  # the stair core, up into the belly
    for yy, o in ((q0, -1), (q1, 1)):
        g.quad("btopg", [(x0, yy, ZD), (x1, yy, ZD), (x1, yy, zc(yy)), (x0, yy, zc(yy))], (0, o, 0), 16.8)
    for xx, o in ((x0, -1), (x1, 1)):
        g.quad("btopg", [(xx, q0, ZD), (xx, q1, ZD), (xx, q1, zc(q1)), (xx, q0, zc(q0))], (o, 0, 0), 16.8)
        [g.bar("bfin", (xx + o * 0.05, q0, z), (xx + o * 0.05, q1, z), 0.06) for z in np.arange(ZD + 0.7, zc(q1), 0.7)]
    for z in np.arange(ZD + 0.7, zc(q0), 0.7):
        g.bar("bfin", (x0, q0 - 0.05, z), (x1, q0 - 0.05, z), 0.06)
    for zz in (0.55, 1.05):
        arc("bsteel", R - 0.05, 0, 360, ZD + zz - 0.04, ZD + zz, 57)
        arc("bsteel", R - 0.06, 0, 360, ZD + zz - 0.04, ZD + zz, 57, True)
    for b in np.arange(0, 360, 7.5):
        c = (cx + (R - 0.05) * np.cos(np.radians(b)) * sx, cy + (R - 0.05) * np.sin(np.radians(b)))
        g.bar("bsteel", (*c, ZD), (*c, ZD + 1.05), 0.05)
    for b in (118.0, 205.0, 262.0):  # glass double doors in white frames, a step and a small canopy over each
        c, s_ = np.cos(np.radians(b)) * sx, np.sin(np.radians(b))
        r0 = R + 0.02
        T = np.array([-s_, c, 0.0])
        O_ = np.array([cx + (r0 + 0.10) * c, cy + (r0 + 0.10) * s_, 0.0])
        n = np.array([c, s_, 0.0])
        up = np.array([0, 0, 1.0])
        P = lambda u, z, d=0.0: tuple(O_ + T * u + up * z + n * d)
        g.quad("bdoor", [P(-1.0, ZB), P(1.0, ZB), P(1.0, 2.75), P(-1.0, 2.75)], n, uv=[(0, 0)] * 4)
        for u0, u1, z0, z1 in ((-1.12, -1.0, ZB, 2.87), (1.0, 1.12, ZB, 2.87), (-0.05, 0.05, ZB, 2.75), (-1.12, 1.12, 2.75, 2.87)):
            g.quad("bframe", [P(u0, z0, 0.03), P(u1, z0, 0.03), P(u1, z1, 0.03), P(u0, z1, 0.03)], n)
        for o, z in ((1, 3.12), (-1, 3.0)):
            g.quad("bframe", [P(-1.6, z), P(1.6, z), P(1.6, z, 1.5), P(-1.6, z, 1.5)], up * o)
        g.quad("bframe", [P(-1.6, 3.0, 1.5), P(1.6, 3.0, 1.5), P(1.6, 3.12, 1.5), P(-1.6, 3.12, 1.5)], n)
        [g.quad("bframe", [P(u, 3.0), P(u, 3.0, 1.5), P(u, 3.12, 1.5), P(u, 3.12)], T * np.sign(u)) for u in (-1.6, 1.6)]
        g.quad("bconc", [P(-1.6, 0.18, 0.2), P(1.6, 0.18, 0.2), P(1.6, 0.18, 1.3), P(-1.6, 0.18, 1.3)], up)
        [g.quad("bconc", [P(u, -0.2, 0.2), P(u, -0.2, 1.3), P(u, 0.18, 1.3), P(u, 0.18, 0.2)], T * np.sign(u)) for u in (-1.6, 1.6)]
        g.quad("bconc", [P(-1.6, -0.2, 1.3), P(1.6, -0.2, 1.3), P(1.6, 0.18, 1.3), P(-1.6, 0.18, 1.3)], n)
    for z in np.arange(ZB + 0.7, ZD - 0.4, 0.7):
        lo = z < 3.4
        [
            (
                arc("bfin", R + 0.16, u, v, z - 0.055, z + 0.055, n),
                ledge("bfin", R, R + 0.16, u, v, z + 0.055, n),
                ledge("bfins", R, R + 0.16, u, v, z - 0.055, n, -1),
            )
            for u, v, n in (((125.5, 197.5, 11), (212.5, 254.5, 7), (269.5, 470.5, 27)) if lo else ((0, 360, 49),))
        ]  # none across the doors


# ---- the pit wall and what stands on it ---------------------------------------------------------------------------------
TALL = 19.5  # the tall mast of the cable camera: it ends well below the bridges' bellies (walk 2024, against the glass cabin beside it)


def mast(g, x, y, h, s=0.55):
    """a guyed lattice mast of the television cable camera, beside the pit wall"""
    c = [(x - s, y - s), (x + s, y - s), (x + s, y + s), (x - s, y + s)]
    for i in range(4):
        p, q = np.array(c[i]), np.array(c[(i + 1) % 4])
        o = (p + q) / 2 - (x, y)
        for sg in (1, -1):
            g.quad("blattice", [(*p, 0.3), (*q, 0.3), (*q, h), (*p, h)], (*(o * sg), 0), uv=[(0, h / 1.1), (1, h / 1.1), (1, 0), (0, 0)])
    g.box("bconc", x - 0.9, x + 0.9, y - 0.9, y + 0.9, -0.1, 0.3)
    g.box("bsteel", x - 0.7, x + 0.7, y - 0.7, y + 0.7, h, h + 0.15)


def mast_rig(g, x, y, h, s=0.55, arm=17.0, roof=(20.0, -26.7, 12.2)):
    """what hangs on the tall one (walk 2024, 1031-1034 s): the winch in its head, a short arm with a pulley on the track's side, thin stays to the pit building's roof"""
    for z in (h - 1.25, h - 0.62):
        g.box("bsteel", x - s + 0.03, x + s - 0.03, y - s + 0.03, y + s - 0.03, z, z + 0.06)
    g.box("bblk", x - 0.24, x + 0.24, y - 0.30, y + 0.30, h - 1.19, h - 0.70)
    g.tube("bdarkm", (x - 0.34, y, h - 0.30), (x + 0.34, y, h - 0.30), 0.17, 10)
    e = (x + 0.35, y + 2.75, arm - 0.95)  # the arm hangs down a little towards the track
    for dx in (-0.22, 0.22):
        g.bar("btruss", (x + dx, y + s, arm), (e[0] + dx, e[1], e[2]), 0.06)
        g.bar("btruss", (x + dx, y + s, arm - 0.42), (e[0] + dx, e[1], e[2] - 0.30), 0.06)
        for k in range(5):
            u, v = k / 5, (k + 1) / 5
            P = lambda q, d: (x + dx + (e[0] - x) * q, y + s + (e[1] - y - s) * q, arm + (e[2] - arm) * q - d * (0.42 - 0.12 * q))
            g.bar("btruss", P(u, k % 2), P(v, 1 - k % 2), 0.035)
    g.box("bblk", e[0] - 0.28, e[0] + 0.28, e[1] - 0.05, e[1] + 0.33, e[2] - 0.38, e[2] + 0.08)
    for a, b in (
        ((x + 0.45, y - s, h - 0.1), roof),
        ((x - 0.45, y - s, h - 0.1), (roof[0] - 0.7, *roof[1:])),
        ((x, y - s, h * 0.60), (roof[0] + 6.0, *roof[1:])),
    ):
        g.bar("btruss", a, b, 0.018)


def rostrum(g, x, y=-10.35, w=2.0, l=2.3, f=2.0, h=4.42, blue=True, glass="bcabglass"):
    """the starter's glass cabin on the pit wall's platform: a steel frame on scaffold legs, glass all round (blue boards round its foot on the one by the start line), a flat open frame for a roof, steps on the lane's side"""
    y1, y0, x1, q = y, y - w, x + l, 0.07
    T = lambda A, B, r=0.03: g.tube("bpostd", A, B, r, 6)
    for a in (x, x1):
        for b in (y0, y1):
            g.box("bpostd", a - q / 2, a + q / 2, b - q / 2, b + q / 2, 0.0, h + 0.32)
            g.box("bsteel", a - 0.12, a + 0.12, b - 0.12, b + 0.12, 0.0, 0.04)
        for z in (f, f + 1.0, h, h + 0.32):
            g.box("bpostd", a - q / 2, a + q / 2, y0, y1, z - q / 2, z + q / 2)
        T((a, y0, 0.25), (a, y1, f - 0.1))
        T((a, y0, 0.9), (a, y1, 0.9))
    for b in (y0, y1):
        for z in (f, f + 1.0, h, h + 0.32):
            g.box("bpostd", x, x1, b - q / 2, b + q / 2, z - q / 2, z + q / 2)
        for a in np.linspace(x, x1, max(3, int(round(l / 1.05)) + 1))[1:-1]:
            g.box("bpostd", a - 0.025, a + 0.025, b - 0.025, b + 0.025, f, h + 0.32)
        T((x, b, 0.25), (x1, b, f - 0.1))
        T((x1, b, 0.25), (x, b, f - 0.1))
        T((x, b, 0.9), (x1, b, 0.9))
    for a in np.linspace(x, x1, 5)[1:-1]:
        g.bar("bpostd", (a, y0, h + 0.3), (a, y1, h + 0.3), 0.04)
    g.box("bsteel", x, x1, y0, y1, f - 0.08, f)
    g.box("bpostd", x - 0.05, x1 + 0.05, y0 - 0.05, y1 + 0.05, h, h + 0.04)
    g.box("bpostd", x + 0.4, x1 - 0.4, y1 - 0.75, y1 - 0.25, f + 0.72, f + 0.78)  # the desk
    lo = f + 1.0 if blue else f + 0.04
    k = [(0, 1), (1, 1), (1, 0), (0, 0)]
    r = [(1, 1), (0, 1), (0, 0), (1, 0)]
    for a, o in ((x, -1), (x1, 1)):
        if blue:
            g.quad(
                "bblue",
                [(a + o * 0.05, y1, f), (a + o * 0.05, y0, f), (a + o * 0.05, y0, f + 1.0), (a + o * 0.05, y1, f + 1.0)],
                (o, 0, 0),
                uv=k if o < 0 else r,
            )
        g.quad(glass, [(a, y1, lo), (a, y0, lo), (a, y0, h), (a, y1, h)], (o, 0, 0), 4.0)
    for b, o in ((y0, -1), (y1, 1)):
        if blue:
            g.quad(
                "bblue",
                [(x, b + o * 0.05, f), (x1, b + o * 0.05, f), (x1, b + o * 0.05, f + 1.0), (x, b + o * 0.05, f + 1.0)],
                (0, o, 0),
                uv=r if o > 0 else k,
            )
        g.quad(glass, [(x, b, lo), (x1, b, lo), (x1, b, h), (x, b, h)], (0, o, 0), 4.0)
    n = max(6, int(round(f / 0.27)))
    d = 0.24  # the steps, along the platform
    for i in range(n):
        z = (i + 1) * f / n - 0.03
        g.box("bpostd", x1 + 0.08 + (n - 1 - i) * d, x1 + 0.34 + (n - 1 - i) * d, y0 + 0.2, y0 + 1.0, z - 0.03, z)
    for b in (y0 + 0.2, y0 + 1.0):
        g.bar("bpostd", (x1 + 0.2 + n * d, b, 0.0), (x1 + 0.05, b, f), 0.06)
        g.bar("bpostd", (x1 + 0.2 + n * d, b, 0.95), (x1 + 0.05, b, f + 0.95), 0.04)
        g.bar("bpostd", (x1 + 0.2 + n * d, b, 0.0), (x1 + 0.2 + n * d, b, 0.95), 0.04)


def clock_arch(g, x, y1=-10.75, y0=-16.4, z0=4.0, z1=5.75):
    """the green clock board at the pit exit: one broad leg on the pit wall's platform, the board reaching out over the fast lane, its outer top corner round, a pale plate with the circuit's name under it"""
    t, w = 0.30, 1.05
    r = 0.5
    a = np.radians(np.linspace(0, 90, 6))
    top = [(y0 + r - r * np.sin(v), z1 - r + r * np.cos(v)) for v in a]
    ring = [(y0, z0), (y1, z0), (y1, z1), *top]
    for o in (-1, 1):
        g.endcap("bgreen", x + o * t, o, ring, 4.0)
    for p, q in zip(ring, ring[1:] + ring[:1]):
        n = (q[1] - p[1], p[0] - q[0])
        c = ((p[0] + q[0]) / 2 - (y0 + y1) / 2, (p[1] + q[1]) / 2 - (z0 + z1) / 2)
        n = n if n[0] * c[0] + n[1] * c[1] > 0 else (-n[0], -n[1])
        if np.hypot(*n) > 1e-6:
            g.quad("bgreen", [(x - t, *p), (x + t, *p), (x + t, *q), (x - t, *q)], (0, *n), 4.0)
    for o in (-1, 1):
        b = x + o * (t + 0.01)
        m = (y0 + 0.03, y1 - 0.03)
        g.quad(
            "bclockf",
            [(b, m[1], z0 + 0.03), (b, m[0], z0 + 0.03), (b, m[0], z1 - 0.08), (b, m[1], z1 - 0.08)],
            (o, 0, 0),
            uv=[(0, 1), (1, 1), (1, 0), (0, 0)] if o < 0 else [(1, 1), (0, 1), (0, 0), (1, 0)],
        )
    g.box("bgreen", x - t, x + t, y1 - w, y1, -0.1, z0)
    g.box("bconc", x - 0.55, x + 0.55, y1 - w - 0.2, y1 + 0.1, -0.1, 0.16)
    g.box("bpanelp", x - t + 0.08, x + t - 0.08, y0 + 0.5, y1 - w, z0 - 0.42, z0)
    g.bar("bgreen", (x, y1 - w, z0 - 1.1), (x, y1 - w - 0.9, z0 - 0.3), 0.14)


def light_arm(g, x, y0=14.6, y1=7.0, h=4.05, top=6.8):
    """a repeater of the start lights (walk 2024, 1055 s and 0-4 s): a round grey mast between the fence and the stand's wall, propped at its foot, a thin
    arm out over the lawn held by two stays from the mast's head, five black boxes with two lamps each at its end, facing the grid"""
    T = lambda a, b, r, n=8, key="bpostg": g.tube(key, a, b, r, n)
    T((x, y0, -0.1), (x, y0, top), 0.115, 10)
    g.box("bconc", x - 0.4, x + 0.4, y0 - 0.4, y0 + 0.4, -0.1, 0.12)
    g.box("bpostg", x - 0.13, x + 0.13, y0 - 0.13, y0 + 0.13, top, top + 0.03)
    T((x, y0, h), (x, y1, h + 0.12), 0.055)
    T((x, y0 - 1.5, 0.0), (x, y0, 1.75), 0.045, 6)  # the arm, rising a little; the prop on the track's side
    for k in (0.62, 0.97):
        g.bar("btruss", (x, y0, top - 0.05), (x, y0 + (y1 - y0) * k, h + 0.10), 0.022)
    for k in range(5):
        y = y1 + 0.22 + k * 0.53
        z1 = h + 0.02
        z0 = z1 - 1.08
        g.box("bblk", x - 0.14, x + 0.14, y - 0.19, y + 0.19, z0, z1)
        for z in (z1 - 0.30, z1 - 0.78):
            R = lambda r, o: [(x - o, y + r * np.cos(v), z + r * np.sin(v)) for v in np.radians(np.arange(22.5, 360, 45))]
            [g.quad("bdarkm", [R(0.15, 0.146)[q] for q in Q], (-1, 0, 0), 2.0) for Q in ((0, 1, 2, 3), (0, 3, 4, 7), (4, 5, 6, 7))]
            g.quad(
                "bblk",
                [
                    (x - 0.14, y - 0.16, z + 0.17),
                    (x - 0.14, y + 0.16, z + 0.17),
                    (x - 0.34, y + 0.12, z + 0.14),
                    (x - 0.34, y - 0.12, z + 0.14),
                ],
                (0, 0, 1),
                2.0,
            )
            g.quad(
                "bblk",
                [
                    (x - 0.14, y - 0.16, z + 0.165),
                    (x - 0.14, y + 0.16, z + 0.165),
                    (x - 0.34, y + 0.12, z + 0.135),
                    (x - 0.34, y - 0.12, z + 0.135),
                ],
                (0, 0, -1),
                2.0,
            )  # the peak over each lamp


def wall_poles(g):
    """two poles behind the fence at the grid (walk 2024, 1070 s): a grey tube with a small lamp and two signs, a slim aerial further on"""
    x, y = 171.5, 14.2
    g.tube("bpostg", (x, y, -0.1), (x, y, 6.6), 0.10, 10)
    g.tube("bpostg", (x, y, 6.45), (x + 0.55, y - 0.35, 6.75), 0.03, 6)
    g.box("bblk", x + 0.42, x + 0.78, y - 0.55, y - 0.25, 6.62, 6.86)
    g.tube("bpostg", (x + 1.6, y, 0.0), (x, y, 1.9), 0.04, 6)
    for k in (-0.31, 0.31):
        g.box("bplain", x - 0.15, x - 0.12, y + k - 0.27, y + k + 0.27, 2.05, 2.65)
    x, y = 183.5, 14.2
    g.tube("bpostg", (x, y, -0.1), (x, y, 4.2), 0.045, 6)
    g.tube("bpostg", (x, y, 4.2), (x, y, 8.4), 0.03, 6)
    g.tube("bpostg", (x, y, 8.4), (x, y, 10.4), 0.014, 5)


def build(m, B):
    g = G(m)
    f = m.flip
    m.flip = False
    stand(g, B)
    roof(g)
    bridge(g, W16 - DEEP, W16)
    bridge(g, W1, W1 + DEEP)
    for t in TOWERS:
        tower(g, *t)
    ys = np.linspace(23.0, 72.5, 24)  # the ribbed glass between the stand's roof and the higher bridges
    for x, o in ((W16 + 0.10, 1), (W1 - 0.10, -1)):
        lo, hi = np.interp(ys, *np.array(ROOF_OUT).T), lens(ys)[0] - 0.55
        for a, b, z0, z1, z2, z3 in zip(ys[:-1], ys[1:], lo[:-1], lo[1:], hi[1:], hi[:-1]):
            if min(z2 - z1, z3 - z0) > 0.05:
                g.quad("bfglass", [(x, a, z0), (x, b, z1), (x, b, z2), (x, a, z3)], (o, 0, 0), 4.0)
                g.quad(
                    "bfin2",
                    [
                        (x + o * 0.02, a - 0.05, z0),
                        (x + o * 0.02, a + 0.05, z0),
                        (x + o * 0.02, a + 0.05, z3),
                        (x + o * 0.02, a - 0.05, z3),
                    ],
                    (o, 0, 0),
                )
    PB.build(g, B, TOWERS, TR)
    mast(g, 241.5, -11.2, h=13.8, s=0.40)
    mast(g, 5.1, -11.2, h=TALL)
    mast_rig(g, 5.1, -11.2, TALL)
    rostrum(g, 198.4)
    rostrum(g, 7.2, w=2.1, l=3.1, f=2.4, h=4.85, blue=False)
    clock_arch(g, 321.0)
    light_arm(g, 229.0)
    light_arm(g, 86.0)
    wall_poles(g)
    for x in np.arange(8.0, 366.0, 23.5):
        g.box("bblk", x, x + 0.42, 20.0 - 0.95, 20.0 - 0.45, 1.75, 2.45)
        g.bar("bblk", (x + 0.21, 20.0 - 0.5, 2.1), (x + 0.21, 20.0, 2.1), 0.06)  # the loudspeakers on the wall under the seats
    for dy, zt in (
        (-0.25, TALL - 0.3),
        (0.25, TALL - 0.3),
    ):  # the cable camera's two lines, from the tall mast's head down to the short one's, hanging a little (walk 2024, 0 s)
        u = np.linspace(0, 1, 9)
        L_ = [(5.1 + (241.5 - 5.1) * v, -11.2 + dy, zt + (13.7 - zt) * v - 4 * 1.9 * v * (1 - v)) for v in u]
        for p, q in zip(L_[:-1], L_[1:]):
            g.bar("btruss", p, q, 0.022)
    m.flip = f


def materials(w, tx, conc, brand):
    """everything above that buildings.py does not have already"""
    S = {k: tx(tex_seats(k, 11 + i)) for i, k in enumerate(MIX)}
    M = {}
    for k, t in S.items():
        M[f"seat_{k}"] = w.material(f"Bld_Seats_M{k.upper()}", (0.82, 0.81, 0.80), 0.55, tex=t, alpha=0.4, double=True)
        M[f"pan_{k}"] = w.material(f"Bld_Cushion_M{k.upper()}", (0.76, 0.75, 0.74), 0.55, tex=t, alpha=0.4, double=True)
    for k, tt in S.items():
        M[f"seat_{k}u"] = w.material(f"Bld_Seats_Shade_M{k.upper()}", (0.70, 0.68, 0.69), 0.6, tex=tt, alpha=0.4, double=True)
        M[f"pan_{k}u"] = w.material(
            f"Bld_Cushion_Shade_M{k.upper()}", (0.62, 0.61, 0.61), 0.6, tex=tt, alpha=0.4, double=True
        )  # the upper tier, always in the roof's shade
    M |= {
        "bconcu": w.material("Bld_Concrete_Upper_Tier", (0.50, 0.50, 0.49), 0.92, tex=conc),
        "bstairu": w.material("Bld_Step_Upper_Tier", (0.56, 0.56, 0.55), 0.92, tex=conc),
    }
    M |= {
        "bfrontwall": w.material("Bld_Front_Wall", (1, 1, 1), 0.92, tex=tx(tex_wall())),
        "bconcd": w.material("Bld_Concrete_Shade", (0.34, 0.34, 0.335), 0.92, tex=conc),
        "bunder": w.material("Bld_Tier_Underside", (0.46, 0.45, 0.43), 0.92, tex=conc),
        "bshade": w.material("Bld_Recess", (0.085, 0.09, 0.092), 0.9, tex=conc, double=True),
        "bcold": w.material("Bld_Column_Shade", (0.26, 0.26, 0.255), 0.9, tex=conc),
        "brailk": w.material("Bld_Rail_Dark", (0.13, 0.14, 0.145), 0.5, metal=0.3),
        "bredp": w.material("Bld_Red_Panel", (0.62, 0.05, 0.06), 0.6),
        "bedge": w.material("Bld_Tier_Edge", (0.86, 0.85, 0.82), 0.85, tex=conc),
        "bcol": w.material("Bld_Column", (0.60, 0.585, 0.55), 0.88, tex=conc),
        "bendwarm": w.material("Bld_End_Wall", (1.0, 0.82, 0.63), 0.85, tex=conc),
        "brailw": w.material("Bld_Rail_Pale", (0.52, 0.53, 0.54), 0.5, metal=0.3, double=True),
        "bpanelp": w.material("Bld_Box_Panel", (0.62, 0.63, 0.63), 0.6),
        "bbalus": w.material(
            "Bld_Balustrade", (1, 1, 1), 0.12, tex=tx(tex_glass(10, 1, (66, 88, 96), (128, 136, 138), 61, 512, 32)), metal=0.25
        ),
        "blounge": w.material(
            "Bld_Lounge_Glass", (1, 1, 1), 0.10, tex=tx(tex_glass(8, 2, (30, 46, 54), (84, 92, 94), 62, 512, 128)), metal=0.35, double=True
        ),
        "bboxglass": w.material(
            "Bld_Box_Glass", (1, 1, 1), 0.10, tex=tx(tex_glass(8, 1, (128, 152, 146), (196, 202, 198), 63, 512, 128)), metal=0.3
        ),
        "bboxglass2": w.material(
            "Bld_Corner_Glass", (1, 1, 1), 0.08, tex=tx(tex_glass(5, 3, (70, 128, 128), (170, 184, 180), 64, 256, 256)), metal=0.35
        ),
        "bsoffit": w.material("Bld_Soffit", (0.93, 0.98, 1.0), 0.6, tex=tx(tex_soffit()), metal=0.0),
        "bnose": w.material("Bld_Roof_Nose", (0.74, 0.75, 0.77), 0.42, metal=0.35),
        "brim2": w.material("Bld_Wing_Rim", (0.86, 0.87, 0.88), 0.35, metal=0.15, double=True),
        "bgap": w.material("Bld_Wing_Gap", (0.16, 0.17, 0.18), 0.7),
        "bclad": w.material("Bld_Wing_Cladding", (0.74, 0.81, 0.90), 0.42, tex=tx(tex_clad()), metal=0.15),
        "bwpad": w.material("Bld_Wing_Pad", (0.55, 0.60, 0.67), 0.5, metal=0.1),
        "bwback": w.material("Bld_Wing_Pocket", (0.66, 0.70, 0.75), 0.6),
        "bfins": w.material("Bld_Tower_Fin_Under", (0.13, 0.16, 0.165), 0.8),
        "bwdark": w.material("Bld_Wing_Pocket_Glass", (0.050, 0.062, 0.066), 0.25),
        "bwlat": w.material("Bld_Wing_Pocket_Frame", (0.30, 0.32, 0.33), 0.6),
        "bendcool": w.material("Bld_End_Wall_T1", (0.98, 0.97, 0.90), 0.88, tex=conc),
        "bcapd": w.material("Bld_Tower_Louvres", (0.115, 0.115, 0.12), 0.6, metal=0.3),
        "btopg": w.material("Bld_Tower_Top_Glass", (0.78, 0.82, 0.82), 0.20, tex=tx(tex_tower(57)), metal=0.05),
        "bbelly": w.material("Bld_Wing_Belly", (0.90, 0.94, 1.0), 0.38, tex=tx(tex_belly()), metal=0.30),
        "bsign": w.material("Bld_Wing_Sign", (1, 1, 1), 0.6, tex=w.texture(tex_sign(brand))),
        "btowerg": w.material("Bld_Tower_Glass", (1, 1, 1), 0.20, tex=tx(tex_tower()), metal=0.0),
        "bfin": w.material("Bld_Tower_Fin", (0.135, 0.160, 0.160), 0.85),
        "bshop": w.material("Bld_Tower_Ground", (1, 1, 1), 0.12, tex=tx(tex_glass(9, 4, (34, 44, 48), (92, 98, 98), 66)), metal=0.3),
        "bpostd": w.material("Bld_Cabin_Frame", (0.115, 0.125, 0.12), 0.55, metal=0.3),
        "bpostg": w.material("Bld_Post_Grey", (0.30, 0.31, 0.32), 0.55, metal=0.3),
        "bblk": w.material("Bld_Speaker", (0.022, 0.023, 0.026), 0.7),
        "bgreen": w.material("Bld_Clock_Arch", (0.012, 0.145, 0.066), 0.5),
        "bclockf": w.material("Bld_Clock_Face", (1, 1, 1), 0.5, tex=w.texture(tex_clock(brand))),
        "bblue": w.material(
            "Bld_Cabin_Board",
            (1, 1, 1),
            0.6,
            tex=w.texture(
                art(
                    brand,
                    "lc_cabin_blue",
                    640,
                    278,
                    (384, 167),
                    lambda BT, W, H: (
                        BT.rect(0, 0, W, H, "#1450A8") + "".join(BT.BADGE(W * u - H * 0.27, H * 0.23, H * 0.54) for u in (0.27, 0.73))
                    ),
                )
            ),
        ),
        "bcabglass": w.material("Bld_Cabin_Glass", (0.50, 0.62, 0.60), 0.08, alpha="BLEND", double=True, metal=0.1),
        "bband": w.material("Bld_Pit_Band", (1, 1, 1), 0.6, tex=tx(tex_band(brand))),
        "bband2": w.material("Bld_Pit_Band_Upper", (1, 1, 1), 0.6, tex=tx(tex_band(brand))),
        "bbandp": w.material("Bld_Pit_Band_Plum", (0.145, 0.045, 0.16), 0.5),
        "bgallery": w.material("Bld_Pit_Gallery", (0.62, 0.66, 0.66), 0.16, tex=tx(tex_gallery()), metal=0.12),
        "broll": w.material("Bld_Pit_Roll", (0.66, 0.67, 0.68), 0.34, metal=0.45),
        "brollp": w.material("Bld_Pit_Roll_Plum", (0.30, 0.16, 0.26), 0.36, metal=0.3),
        "bseam": w.material("Bld_Pit_Roll_Seam", (0.40, 0.41, 0.42), 0.5, metal=0.3),
        "bdarkm": w.material("Bld_Pit_Shadow_Gap", (0.10, 0.105, 0.11), 0.7),
        "blattice": w.material("Bld_Mast_Lattice", (1, 1, 1), 0.45, tex=tx(tex_lattice()), metal=0.3, alpha=0.4, double=True),
    }
    M |= (
        PB.materials(w, tx, conc, brand, png_, _noise, art)
        | SB.materials(w, tx, conc, brand, png_, _noise, art)
        | {"broofp": w.material("Bld_Roof_Panels", (0.92, 0.92, 0.92), 0.6, tex=tx(tex_roof()), metal=0.1, alpha=0.4)}
    )
    for k, c in enumerate(((0.95, 0.40, 0.13), (0.84, 0.16, 0.12), (0.96, 0.76, 0.12))):
        M[f"disc{k}"] = w.material(f"Bld_Light_{k}", c, 0.5)
        M[f"disc{k}t"] = w.material(f"Bld_Light_Top_{k}", tuple(min(1.0, v * 1.0 + 0.10) for v in c), 0.4)
    w.mats[M["bcabglass"]]["pbrMetallicRoughness"]["baseColorFactor"] = [0.20, 0.38, 0.38, 0.45]
    for k in range(3):  # daylight falls through them: the linings and the glass glow a little, as in the shade of the real roof
        for q, e in ((f"disc{k}", 0.30), (f"disc{k}t", 0.75)):
            j = w.mats[M[q]]
            j["emissiveFactor"] = [round(float(v) * e, 3) for v in j["pbrMetallicRoughness"]["baseColorFactor"][:3]]
    return M
