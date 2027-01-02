"""The circuit's buildings as their own scenery file (public/tracks/<id>/scenery/buildings.glb), so they build in seconds.

    python buildings.py OUT.glb TRACK_DATA.json

Outlines and heights: data/buildings_osm.json ((c) OpenStreetMap contributors, ODbL). Shapes, tiers, colours: read by eye
from photos and the race onboards. Local axes of the stand complex: x = lap distance along the main straight, y = to the
left of travel, z up (metres), origin on the GP centre line at s 0.
"""

import io, json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import frame as FR
from glb_writer import W
import mainstraight as MST, t1stands as T1S, raceweek as RW, underpass as UP, surround as SUR, depot as DEP, lake as LK, paddock24 as P24, hairpin as HP, bankside as BSD, houses as HS, trackside as TSD, gardens as GDN, freight as FRT, t12bank as T12B, wall16 as W16

V2 = Path(__file__).resolve().parent
DATA = V2.parent / "data"
TEX = V2.parent / "textures"
BRAND = V2 / "out/brand"
OSM = json.loads((DATA / "buildings_osm.json").read_text())["ways"]
O = np.array([270.5704, -134.2047])
E = np.array([-0.97355943, -0.22843388])
L = np.array([-E[1], E[0]])


def cross2(a, b):
    return a[0] * b[1] - a[1] * b[0]


class Mesh:
    """quads and grids per material, in local (x, y, z); normals come from the winding (counter-clockwise from outside)"""

    def __init__(s):
        s.d = {}
        s.flip = False

    def add(s, key, V, N, UV, F):
        q = s.d.setdefault(key, [[], [], [], [], 0])
        V = np.asarray(V, float)
        q[0].append(V)
        q[1].append(np.asarray(N, float))
        q[2].append(np.asarray(UV, float))
        q[3].append(np.asarray(F, int) + q[4])
        q[4] += len(V)

    def quad(s, key, a, b, c, d, uv=None, tile=None):
        if s.flip:
            if uv is None:
                P = np.array([a, b, c, d], float)
                u, v = np.linalg.norm(P[1] - P[0]) / (tile or 1.0), np.linalg.norm(P[3] - P[0]) / (tile or 1.0)
                uv = [(0, v), (u, v), (u, 0), (0, 0)]
            return s._quad(key, b, a, d, c, [uv[1], uv[0], uv[3], uv[2]], tile)
        return s._quad(key, a, b, c, d, uv, tile)

    def _quad(s, key, a, b, c, d, uv=None, tile=None):
        P = np.array([a, b, c, d], float)
        n = np.cross(P[1] - P[0], P[2] - P[0])
        if np.linalg.norm(n) < 1e-9:
            n = np.cross(P[2] - P[0], P[3] - P[0])
        n /= np.linalg.norm(n) + 1e-12
        if uv is None:
            u = np.linalg.norm(P[1] - P[0])
            v = np.linalg.norm(P[3] - P[0])
            t = tile or 1.0
            uv = [(0, v / t), (u / t, v / t), (u / t, 0), (0, 0)]
        s.add(key, P, np.repeat(n[None], 4, 0), uv, [[0, 1, 2], [0, 2, 3]])

    def grid(s, key, P, UV, flip=False):
        """P (m, n, 3) smooth surface; normal = d/dn x d/dm unless flip"""
        P = np.asarray(P, float)
        m, n = P.shape[:2]
        du = np.gradient(P, axis=0)
        dv = np.gradient(P, axis=1)
        N = np.cross(du, dv)
        N /= np.linalg.norm(N, axis=2, keepdims=True) + 1e-12
        N = -N if flip else N
        i = np.arange(m * n).reshape(m, n)
        a, b, c, d = (q.ravel() for q in (i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]))
        F = np.r_[np.c_[a, b, c], np.c_[a, c, d]]
        F = F[:, ::-1] if flip else F
        s.add(key, P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(UV, float).reshape(-1, 2), F)

    def box(s, key, x0, x1, y0, y1, z0, z1, tile=4.0, top=True, bottom=False, topkey=None):
        s.prism(key, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], z0, z1, tile, top, bottom, topkey)

    def prism(s, key, ring, z0, z1, tile=4.0, top=True, bottom=False, topkey=None, vscale=None):
        R = np.asarray(ring, float)
        R = R[:-1] if np.allclose(R[0], R[-1]) else R
        if 0.5 * np.sum(R[:, 0] * np.roll(R[:, 1], -1) - np.roll(R[:, 0], -1) * R[:, 1]) < 0:
            R = R[::-1]
        u = 0.0
        for p, q in zip(R, np.roll(R, -1, 0)):
            l = np.linalg.norm(q - p)
            vt = (z1 - z0) / (vscale or tile)
            s._quad(key, (*p, z0), (*q, z0), (*q, z1), (*p, z1), [(u / tile, vt), ((u + l) / tile, vt), ((u + l) / tile, 0), (u / tile, 0)])
            u += l
        from shapely.geometry import Polygon
        from shapely import constrained_delaunay_triangles as cdt

        for on, z, up in ((top, z1, True), (bottom, z0, False)):
            if not on:
                continue
            for t in cdt(Polygon(R)).geoms:
                P = np.array(t.exterior.coords)[:3]
                ccw = cross2(P[1] - P[0], P[2] - P[0]) > 0
                P = P if ccw == up else P[::-1]
                s.add(topkey or key, np.c_[P, np.full(3, z)], [[0, 0, 1 if up else -1]] * 3, P / tile, [[0, 1, 2]])


# ---- textures (own work, seeded) ------------------------------------------------------------------------------------
def png(im):
    b = io.BytesIO()
    im.save(b, "PNG", optimize=True)
    return b.getvalue()


def tex_seats(pal, seed):
    """a row of moulded seats seen from the front (u: 32 seats of 0.5 m = 16 m, v: seat height 0.62 m), gaps see-through"""
    r = np.random.default_rng(seed)
    w, h, n = 48, 64, 32
    im = Image.new("RGBA", (w * n, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for k in range(n):
        c = np.array(pal[r.choice(len(pal), p=None)]) * r.uniform(0.92, 1.04)
        x = k * w
        f = lambda g: tuple(int(v) for v in np.clip(c * g, 0, 255)) + (255,)
        d.rounded_rectangle((x + 4, 2, x + w - 5, h - 1), 9, fill=f(0.82))
        d.rounded_rectangle((x + 7, 5, x + w - 8, 40), 7, fill=f(1.0))
        d.rectangle((x + 6, 43, x + w - 7, h - 1), fill=f(0.62))
    return png(im)


def tex_curtain(glass, frame, cols, rows, W_=512, H=512, seed=1, band=0):
    """glazed curtain wall: cols x rows panes with thin frames, panes varied like slightly uneven reflections"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W_, H), frame)
    d = ImageDraw.Draw(im)
    cw, rh = W_ / cols, H / rows
    for i in range(cols):
        for j in range(rows):
            g = r.uniform(0.80, 1.16)
            c = tuple(int(min(255, v * g)) for v in glass)
            d.rectangle((i * cw + 2, j * rh + 2 + band, (i + 1) * cw - 2, (j + 1) * rh - 2), fill=c)
    return png(im)


def tex_louvre(face, gap, rows=22, cols=5, W_=512, H=1056, seed=9, var=0.05, duty=0.62):
    """horizontal blades: each a lit upper face, its own shade under it; the panels between the posts differ a little"""
    r = np.random.default_rng(seed)
    im = np.zeros((H, W_, 3))
    k = H // rows
    f, g = np.array(face, float), np.array(gap, float)
    y = (np.arange(H) % k) / k
    w = np.clip((duty - y) / 0.08, 0, 1)[:, None] * (1.06 - 0.16 * y[:, None])
    cw = W_ / cols
    for i in range(cols):
        a, b = int(i * cw), int((i + 1) * cw)
        v = np.repeat(1 + r.uniform(-var, var, rows // 2), 2 * k)[:H, None]
        im[:, a:b] = ((g + (f - g) * w) * v)[:, None]
        im[:, a : a + 3] = im[:, a : a + 3] * 0.80
    return png(Image.fromarray(np.clip(im, 0, 255).astype(np.uint8)))


def tex_panel(base, seam, cols, rows, W_=512, H=512, seed=2, var=0.03):
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W_, H), seam)
    d = ImageDraw.Draw(im)
    cw, rh = W_ / cols, H / rows
    for i in range(cols):
        for j in range(rows):
            g = 1 + r.uniform(-var, var)
            d.rectangle((i * cw + 1, j * rh + 1, (i + 1) * cw - 1, (j + 1) * rh - 1), fill=tuple(int(min(255, v * g)) for v in base))
    return png(im)


def tex_concrete(n=512, seed=31):
    """in-situ concrete, one 4 m tile: pale grey, faint shutter joints and streaks"""
    r = np.random.default_rng(seed)
    f = np.fft.fft2(r.normal(0, 1, (n, n)))
    k = np.hypot(np.fft.fftfreq(n)[:, None], np.fft.fftfreq(n)[None]) * n
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-1.3))
    c = (c - c.mean()) / c.std()
    s_ = np.real(np.fft.ifft(np.fft.fft(r.normal(0, 1, n)) * (np.abs(np.fft.fftfreq(n)) * n + 1) ** -0.8))
    s_ = (s_ - s_.mean()) / s_.std()
    v = 186 + 5 * c + 3 * s_[None] + r.normal(0, 2.0, (n, n))
    v[:: n // 2] -= 16
    v[1 :: n // 2] -= 8
    v[:, :: n // 2] -= 10
    return png(Image.fromarray(np.clip(np.stack([v, v * 0.992, v * 0.965], -1), 0, 255).astype(np.uint8)))


def tex_oval(kind):
    """the wing's long oval panel: our lockup on the board colour of 2026 (green)"""
    import brand_kit as BK, board_themes as BT

    p = BRAND / f"lc_theme_{kind}.png"
    BK.render([(str(p), BT.art(kind, BK.badge, BK.DEFS))])
    return png(Image.open(p).convert("RGB").resize((2048, 256), Image.LANCZOS))


# ---- stand A, roof, wings, towers, pit building ----------------------------------------------------------------------
X0, X1 = 7.3, 336.8  # the stand between the wings
XS, XE = (
    -28.5,
    372.6,
)  # its seats run on under both bridges, about 5 m out past each (satellite with the lean taken off, photos 1795627088874 and 1795444408254)
AISLE = 13.73  # a stair every 24th part of the stand's length


def patch(x, z):
    """which seat mix: 0 warm (yellow / orange / red), 1 pale (cream / grey / yellow), 2 deep (red / dark red / orange)"""
    v = np.sin(x / 31.0 + z * 0.21) + 0.7 * np.sin(x / 13.7 - z * 0.33 + 1.3) + 0.35 * np.sin(x * 1.7 + z * 2.9)
    return 1 if v > 0.55 else 2 if v < -0.75 else 0


def rows(m, key, x0, x1, y0, z0, y1, z1, pitch=0.80, aisle=AISLE):
    """one seating tier: concrete steps and a strip of seats per row, stairs left free"""
    n = int(round((y1 - y0) / pitch))
    dy, dz = (y1 - y0) / n, (z1 - z0) / n
    na = max(1, int(round((x1 - x0) / aisle)))
    X = np.linspace(x0, x1, na + 1)
    for k in range(n):
        y, z = y0 + k * dy, z0 + k * dz
        m.quad("bconc", (x1, y, z - dz), (x0, y, z - dz), (x0, y, z), (x1, y, z), tile=4.0)
        m.quad("bconc", (x1, y, z), (x0, y, z), (x0, y + dy, z), (x1, y + dy, z), tile=4.0)
        ys = (
            y + 0.42 * dy
        )  # upright: the game seats people only on panels that stand up (crowds.ts); the cushions give the colour from above
        for a, b in zip(X[:-1], X[1:]):
            a, b = a + 0.65, b - 0.65
            u0 = ((k * 7 + int(a)) % 32) / 32
            u = (b - a) / 16.0
            c = patch((a + b) / 2, z)
            m.quad(
                f"{key}{c}",
                (b, ys, z + 0.12),
                (a, ys, z + 0.12),
                (a, ys + 0.12, z + 0.80),
                (b, ys + 0.12, z + 0.80),
                [(u0, 1), (u0 + u, 1), (u0 + u, 0), (u0, 0)],
            )
            m.quad(
                f"{key}{c}".replace("seat", "pan"),
                (b, ys - 0.32, z + 0.42),
                (a, ys - 0.32, z + 0.42),
                (a, ys, z + 0.44),
                (b, ys, z + 0.44),
                [(u0, 0.60), (u0 + u, 0.60), (u0 + u, 0.10), (u0, 0.10)],
            )
    # stairs: lighter half steps
    for x in X[1:-1]:
        m.quad(
            "bstair", (x + 0.55, y0, z0 + 0.03), (x - 0.55, y0, z0 + 0.03), (x - 0.55, y1, z1 + 0.03), (x + 0.55, y1, z1 + 0.03), tile=2.0
        )


def rail(m, x0, x1, y, z, h=1.05, step=2.0):
    for zz in (z + h, z + h * 0.55):
        m.box("bsteel", x0, x1, y - 0.025, y + 0.025, zz - 0.025, zz + 0.025, top=True)
    for x in np.arange(x0, x1 + 1e-6, (x1 - x0) / max(1, round((x1 - x0) / step))):
        m.box("bsteel", x - 0.03, x + 0.03, y - 0.03, y + 0.03, z, z + h, top=False)


def lens(y, y0=-71.6, y1=67.2):
    t = np.clip(2 * (y - (y0 + y1) / 2) / (y1 - y0), -1, 1)
    a = np.abs(t)
    return 33.7 + 5.0 * (1 - a**2.0) + 0.10, 33.7 - 5.9 * (
        1 - a**2.3
    ) - 0.10  # lower edge 27.7 m in the middle, resting on the towers (29.75 m): pole lap, 20 frames


def wing(m, xa, xb):
    m.flip = False
    """the roof bridge across the straight: eye-shaped in elevation, 139 m long, 31 m wide, 10.5 m deep in the middle"""
    y = np.linspace(-71.6, 67.2, 61)
    zt, zb = lens(y)
    xs = np.linspace(xa, xb, 5)
    uv = lambda s: np.stack(np.broadcast_arrays(xs[:, None] / s, y[None] / s), -1)
    g = lambda z: np.stack(np.broadcast_arrays(xs[:, None], y[None], z[None]), -1)
    m.grid("broof", g(zt), uv(12.0))
    m.grid("bwing_under", g(zb), uv(12.0), flip=True)
    for x, sx in ((xa, -1), (xb, 1)):
        v = np.linspace(0, 1, 9)
        Z = zb[:, None] + (zt - zb)[:, None] * v[None]
        X = np.full_like(Z, x) + sx * 0.0
        P = np.stack([X, np.repeat(y[:, None], 9, 1), Z], -1)
        m.grid("bwing", P, np.stack([P[..., 1] / 12.0, -P[..., 2] / 12.0], -1), flip=sx < 0)

        # the long oval panel (our lockup) and the two rounded openings near the tips
        def oval(key, yc, ly, zc, lz, off, e, uvm):
            th = np.linspace(0, 2 * np.pi, 65)[:-1]
            c, s_ = np.cos(th), np.sin(th)
            py = yc + ly / 2 * np.sign(c) * np.abs(c) ** (2 / e[0])
            pz = zc + lz / 2 * np.sign(s_) * np.abs(s_) ** (2 / e[1])
            P = np.c_[np.full(64, x + sx * off), py, pz]
            U = np.c_[0.5 + (py - yc) / ly * (sx if uvm else 1), 0.5 - (pz - zc) / lz]
            F = [[0, i, i + 1] for i in range(1, 63)]
            if sx < 0:
                F = [f[::-1] for f in F]
            m.add(key, P, [[sx, 0, 0]] * 64, U, F)

        # (photo 76, tips and panel ends fitted: the panel is 59 m long, the openings lie 34-45 m from the middle)
        def drop(key, sg, off, k):  # rounded triangle: blunt towards the middle, pointed at the tip
            q = np.array([[34.0, 31.85], [34.0, 34.85], [45.2, 33.65], [45.2, 32.85]])
            c0 = q.mean(0)
            q = c0 + (q - c0) * [0.96 if k < 1 else 1.0, k]
            from shapely.geometry import Polygon

            r = np.array(Polygon(q).buffer(-0.55 if k == 1 else -0.45).buffer(0.55 if k == 1 else 0.45, quad_segs=6).exterior.coords)[:-1]
            a = np.sum(r[:, 0] * np.roll(r[:, 1], -1) - np.roll(r[:, 0], -1) * r[:, 1])
            r = r if a > 0 else r[::-1]
            P = np.c_[np.full(len(r), x + sx * off), -2.2 + sg * r[:, 0], r[:, 1]]
            F = [[0, i, i + 1] for i in range(1, len(r) - 1)]
            if sg * sx < 0:
                F = [f[::-1] for f in F]
            m.add(key, P, [[sx, 0, 0]] * len(r), np.zeros((len(r), 2)), F)

        oval("boval_rim", -2.2, 59.6, 33.6, 7.3, 0.05, (6, 2.6), False)
        oval("boval", -2.2, 58.6, 33.6, 6.5, 0.11, (6, 2.6), True)
        for sg in (-1, 1):
            drop("bopen_rim", sg, 0.05, 1.0)
            drop("bdark", sg, 0.09, 0.86)


def tower(m, cx, cy, R=14.0, h=29.75, sx=1):
    """the round office tower under the bridge's pit-side end: fine horizontal louvres all round, a dark open front with stronger ribs towards the track and a lower louvred
    screen standing in front of its far edge (2026 grid walk 8:58-9:07 from the T1 side, pole lap s 5230-5350 from the T16 side); sx: which way along the straight the bridge's back lies"""

    def arc(key, r, a0, a1, z0, z1, n, tw=12.0, back=False):
        a = np.radians(np.linspace(a0, a1, n))
        P = np.stack([np.stack([cx + r * np.cos(a) * sx, cy + r * np.sin(a), np.full(n, z)], -1) for z in (z0, z1)], 1)
        m.grid(
            key,
            P,
            np.stack([np.repeat((a * r / tw)[:, None], 2, 1), np.repeat(np.array([[-z0 / 12.0, -z1 / 12.0]]), n, 0)], -1),
            flip=(sx < 0) != back,
        )

    def ledge(key, r0, r1, a0, a1, z, n):
        a = np.radians(np.linspace(a0, a1, n))
        P = np.stack([np.stack([cx + r * np.cos(a) * sx, cy + r * np.sin(a), np.full(n, z)], -1) for r in (r1, r0)], 1)
        m.grid(key, P, np.zeros((n, 2, 2)), flip=sx < 0)

    A0, A1 = 12.0, 150.0  # the dark front, angles from the straight's direction towards the track
    arc("blouv", R, A1, 360.0 + A0, 4.2, 22.6, 37)
    arc("blouvd", R - 0.35, A0, A1, 4.2, 22.6, 21)
    arc("blouvd", R - 1.6, 0.0, 360.0, 22.6, h, 49)
    arc("btowerbase", R - 0.9, 0.0, 360.0, -0.4, 4.2, 49)
    ledge("btruss", R - 1.6, R + 0.05, 0.0, 360.0, 22.6, 49)
    a = np.linspace(0, 2 * np.pi, 49)
    P = np.stack([np.stack([cx + r * np.cos(a), cy + r * np.sin(a), np.full(49, 4.2)], -1) for r in (R - 0.9, R + 0.02)], 1)
    m.grid("btruss", P, np.zeros((49, 2, 2)))  # the underside over the open ground floor
    for b in (A0, A1):  # the cheeks where the louvres step back
        c, s_ = np.cos(np.radians(b)) * sx, np.sin(np.radians(b))
        p0, p1 = (cx + (R - 0.35) * c, cy + (R - 0.35) * s_), (cx + R * c, cy + R * s_)
        q = [(*p0, 4.2), (*p1, 4.2), (*p1, 22.6), (*p0, 22.6)]
        for r in (q, [q[1], q[0], q[3], q[2]]):
            m._quad("btruss", *r, tile=4.0)
    for z in np.arange(8.4, 22.0, 4.2):  # the floors behind the dark front show as thin edges
        arc("btruss", R - 0.28, A0 + 1.0, A1 - 1.0, z - 0.14, z + 0.14, 15)
    r1 = R + 1.1
    arc("blouv", r1, 48.0, 92.0, 3.0, 19.4, 9)
    arc("blouv", r1 - 0.12, 48.0, 92.0, 3.0, 19.4, 9, back=True)
    ledge("btruss", r1 - 0.12, r1, 48.0, 92.0, 19.4, 9)  # the screen
    for b in (48.0, 92.0):
        c, s_ = np.cos(np.radians(b)) * sx, np.sin(np.radians(b))
        q = [
            (cx + (r1 - 0.12) * c, cy + (r1 - 0.12) * s_, 3.0),
            (cx + r1 * c, cy + r1 * s_, 3.0),
            (cx + r1 * c, cy + r1 * s_, 19.4),
            (cx + (r1 - 0.12) * c, cy + (r1 - 0.12) * s_, 19.4),
        ]
        for r in (q, [q[1], q[0], q[3], q[2]]):
            m._quad("btruss", *r, tile=4.0)
        for z in (5.0, 11.0, 17.0):
            m.prism(
                "btruss",
                [
                    (cx + (R - 0.3) * c - 0.05 * s_, cy + (R - 0.3) * s_ + 0.05 * c),
                    (cx + r1 * c - 0.05 * s_, cy + r1 * s_ + 0.05 * c),
                    (cx + r1 * c + 0.05 * s_, cy + r1 * s_ - 0.05 * c),
                    (cx + (R - 0.3) * c + 0.05 * s_, cy + (R - 0.3) * s_ - 0.05 * c),
                ],
                z,
                z + 0.1,
                tile=2.0,
                bottom=True,
            )


def tex_garhead():
    """four garage heads side by side (32.2 m x 1 m): a dark strip with the garage's name, pale shutter boxes"""
    im = [Image.open(BRAND / "lc_name_carbon.png").convert("RGB")] * 4
    im = [i.crop((0, int(i.height * 0.22), i.width, int(i.height * 0.885))) for i in im]
    O_ = Image.new("RGB", (2048, 64), im[0].getpixel((4, 4)))
    d = ImageDraw.Draw(O_)
    for k in range(4):
        x = k * 512
        d.rectangle((x, 0, x + 511, 9), fill=(206, 206, 202))
        q = im[k]
        h = 40
        q = q.resize((int(q.width * h / q.height), h), 3)
        q = q.crop((0, 0, min(q.width, 420), h))
        O_.paste(q, (x + (512 - q.width) // 2, 14))
        d.rectangle((x, 60, x + 511, 63), fill=(150, 152, 152))
    return png(O_)


def tex_garage():
    """the back walls of four garages (32.2 x 3.6 m): dark team panels, a lit ceiling strip, screens, cupboards"""
    r = np.random.default_rng(33)
    O_ = Image.new("RGB", (1024, 128), (26, 28, 32))
    d = ImageDraw.Draw(O_)
    for k, c in enumerate(((36, 58, 48), (40, 44, 66), (60, 38, 36), (44, 46, 50))):
        x = k * 256
        d.rectangle((x, 0, x + 255, 127), fill=tuple(int(v * 0.7) for v in c))
        d.rectangle((x + 8, 4, x + 247, 9), fill=(196, 200, 196))
        for j in range(6):
            u = x + 14 + j * 39
            d.rectangle((u, 18, u + 34, 70), fill=tuple(int(v * r.uniform(0.55, 1.0)) for v in c))
        for j in (1, 4):
            u = x + 16 + j * 39
            d.rectangle((u, 26, u + 29, 46), fill=(70, 92, 110))
        for j in range(4):
            u = x + 12 + j * 60
            h = int(r.uniform(28, 46))
            g = int(r.uniform(52, 120))
            d.rectangle((u, 124 - h, u + 46, 124), fill=(g, g, g + 4))
            d.line((u, 124 - h // 2, u + 46, 124 - h // 2), fill=(30, 30, 32))
    return png(O_)


def tex_band():
    """the yellow band under the gallery, 32.25 x 1.4 m, our name four times"""
    im = Image.open(BRAND / "lc_name_yellow.png").convert("RGB")
    O_ = Image.new("RGB", (2048, 96), im.getpixel((4, 4)))
    im = im.crop((0, int(im.height * 0.22), im.width, int(im.height * 0.885)))
    h = 58
    q = im.resize((int(im.width * h / im.height), h), 3)
    for k in range(4):
        O_.paste(q, (k * 512 + (512 - q.width) // 2, 17))
    return png(O_)


def tex_pitglass():
    """eight panes of 4 m x 4.35 m: grey sky glass, thin mullions, the dark gallery ceiling at its top"""
    r = np.random.default_rng(8)
    O_ = Image.new("RGB", (1024, 136))
    d = ImageDraw.Draw(O_)
    for k in range(16):
        g = r.uniform(0.92, 1.06)
        for y in range(136):
            v = 0.80 + 0.35 * (1 - y / 136)
            d.line((k * 64, y, k * 64 + 63, y), fill=tuple(int(np.clip(c * g * v, 0, 255)) for c in (104, 122, 128)))
        d.line((k * 64, 0, k * 64, 135), fill=(66, 70, 72), width=2)
    d.rectangle((0, 0, 1023, 5), fill=(120, 122, 122))
    return png(O_)


def tex_tvpit():
    im = Image.open(BRAND / "lc_lockup_navy.png").convert("RGB")
    O_ = Image.new("RGB", (512, 276), im.getpixel((8, 8)))
    w = 440
    h = int(im.height * w / im.width)
    O_.paste(im.resize((w, h), 3), (36, (276 - h) // 2))
    return png(O_)


def local(P):
    q = np.asarray(P, float) - O
    return np.c_[q @ E, q @ L]


# ---- the B stands round Turn 1: open concrete stands, two tiers ------------------------------------------------------
def resample(P, step):
    P = np.asarray(P, float)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = max(2, int(round(s[-1] / step)) + 1)
    if len(P) > 2:
        from scipy.interpolate import PchipInterpolator

        f = PchipInterpolator(s, P)
        return f(np.linspace(0, s[-1], n))
    t = np.linspace(0, s[-1], n)
    return np.c_[np.interp(t, s, P[:, 0]), np.interp(t, s, P[:, 1])]


# the ring round Turn 1's outside: front lines by sight lines from pd_007-013 and the plan; the gap between the two is at y -107..-119
T1_CURVE = (
    (-593.5, -156.5),
    (-601, -158.6),
    (-609, -160.8),
    (-624.5, -165.2),
    (-642, -168.3),
    (-656.2, -167.6),
    (-667.8, -163.2),
    (-678.5, -154.0),
    (-687.4, -140.0),
    (-692.6, -128.0),
    (-697.5, -112.7),
)
T1_WEST = ((-701.1, 23.2), (-707.4, -9.7), (-709.5, -40.8), (-704.3, -80.0), (-698.8, -105.5))


def t1_ring():
    """[(front, back, ground level)] in local metres: the backs run parallel to the fronts, the curved stand's first bay closes on the straight stand's end"""
    out = []
    for P_, d0, d1, g_ in ((T1_CURVE, 32.6, 28.5, 2.8), (T1_WEST, 25.5, 25.0, 4.0)):
        f = resample(np.array(P_, float), 6.0)
        k = np.ones(9) / 9
        q = np.r_[
            np.repeat(f[:1], 4, 0) + (np.arange(-4, 0)[:, None]) * (f[1] - f[0]),
            f,
            np.repeat(f[-1:], 4, 0) + np.arange(1, 5)[:, None] * (f[-1] - f[-2]),
        ]
        s = np.c_[np.convolve(q[:, 0], k, "valid"), np.convolve(q[:, 1], k, "valid")]
        t = np.gradient(s, axis=0)
        t /= np.linalg.norm(t, axis=1, keepdims=True)
        n = np.c_[t[:, 1], -t[:, 0]]
        c = np.array([-600.0, -20.0])
        n = n if ((s - c) * n).sum(1).mean() > 0 else -n
        w = np.linspace(d0, d1, len(f))
        b = f + n * w[:, None]
        if P_ is T1_CURVE:
            u = np.clip(np.arange(len(f)) / 4.0, 0, 1)[:, None]
            b = (np.array([-585.6, -188.2]) + (f - f[0]) * 1.1) * (1 - u) + b * u
        out.append((np.array([wloc(p) for p in f]), np.array([wloc(p) for p in b]), g_))
    return out


# ---- the umbrella stands (sections H and K): one open tier under steel-and-membrane umbrellas ------------------------
from shapely.geometry import Polygon as Polygon_, Point as Point_


def way(i):
    return local(OSM[i]["pts"])


def ground(x, y):
    return float(FR.height((O + E * x + L * y)[None])[0]) - BASE


BASE = float(np.median(FR.height(O + E * np.linspace(0, 360, 19)[:, None])))


def ring(c, r, z, n=33):
    a = np.linspace(0, 2 * np.pi, n)
    return np.stack([c[0] + r * np.cos(a), c[1] + r * np.sin(a), np.full(n, z)], -1)


def lathe(m, key, c, prof, n=33, tile=6.0):
    """surface of revolution; prof = (radius, z) from bottom to top along the outside"""
    P = np.stack([ring(c, r, z, n) for r, z in prof], 1)
    a = np.linspace(0, 1, n)
    v = np.r_[0, np.cumsum(np.hypot(*np.diff(np.asarray(prof, float), axis=0).T))]
    m.grid(key, P, np.stack(np.broadcast_arrays(a[:, None] * 2 * np.pi * max(r for r, _ in prof) / tile, -v[None] / tile), -1))


RIMS = {
    "19": (18.8, (5.2, -1.7)),
    "23.5": (21.8, (7.1, -1.3)),
}  # rim height and what to add to ROOFS (east, south; m), fitted to both stands at once: the rims in ph_008-013 and ph_036-048, the light between the shadows on the road and grass in ph_046-054
ROOFS = (
    3.9,
    -6.8,
)  # the map has every roof this far off (working frame): it is drawn from a picture the tall roofs lean in; ph_004-024 and the plan agree on the shift


def umbrella(m, i, rim):
    """where an umbrella stands (map, with the shift above): its column well off the middle, away from the track; its shape: hairpin.py"""
    q = way(i)
    c0 = q[:-1].mean(0)
    R = np.linalg.norm(q[:-1] - c0, axis=1).mean() - 0.8
    w0 = np.array([400.0, 0.0])
    rim, (e_, s_) = RIMS[rim]
    c = c0 + wloc(w0 + ROOFS) - wloc(w0) + np.array([np.array([e_, -s_]) @ E, np.array([e_, -s_]) @ L])
    near = sorted(
        (np.linalg.norm(way(j)[:-1].mean(0) - c0), j)
        for j, o in OSM.items()
        if j != i and o["tags"].get("height") == OSM[i]["tags"]["height"] and o["tags"].get("building:part") == "roof"
    )[0][1]
    t = way(near)[:-1].mean(0) - c0
    k = np.array([-t[1], t[0]]) / np.linalg.norm(t)  # square to its row, on the side away from the track
    k = k if k @ (c - LAP[int(np.argmin(np.linalg.norm(LAP - c, axis=1)))]) > 0 else -k
    a = c + k * 7.6
    HP.umbrella(m, c, a, R, rim, ground(*a), -k, lathe)


def canopies(w):
    """the umbrellas' fabric, rims and stays, written into the track's own file"""
    m = Mesh()
    M = HP.canopy_materials(w, MST._noise, MST.png_)
    w.mats[M["cano_shade"]]["pbrMetallicRoughness"]["baseColorFactor"][3] = 0.0
    n = 0
    for i, q in OSM.items():
        if q["tags"].get("building:part") == "roof" and q["tags"].get("height") in ("19", "23.5"):
            umbrella(m, i, q["tags"]["height"])
    for key in M:
        V, N, UV, F = (np.concatenate(q) for q in m.d[key][:4])
        G = O + V[:, :1] * E + V[:, 1:2] * L
        Ng = N[:, :1] * E + N[:, 1:2] * L
        n += len(F)
        w.tri_mesh(
            f"Prop_{key}",
            np.c_[G[:, 0], V[:, 2] + BASE, -G[:, 1]],
            F,
            UV,
            M[key],
            N=np.c_[Ng[:, 0], N[:, 2], -Ng[:, 1]],
            cast=key == "cano_shade",
        )
    print(f"  canopies: {n} triangles")


def stand_lines(i, cut=None, line=None, true=None, depth=0.0):
    """the mapped body is a ribbon: its long side nearest the track is the front. cut = (a working-frame point near one end, metres): the seats stop that much short of the mapped end"""
    q = way(i)[:-1]
    n = len(q)
    cl = LAP
    d = np.array([np.min(np.linalg.norm(cl - p, axis=1)) for p in q])
    R4 = np.array(Polygon_(q).minimum_rotated_rectangle.exterior.coords)[:4]
    k4 = sorted({int(np.argmin(np.linalg.norm(q - c, axis=1))) for c in R4})
    assert len(k4) == 4, (i, k4)
    seg = [q[np.arange(a, b + 1) % n] for a, b in zip(k4, k4[1:] + [k4[0] + n])]
    dd = [d[np.arange(a, b + 1) % n].mean() for a, b in zip(k4, k4[1:] + [k4[0] + n])]
    ln = [np.linalg.norm(np.diff(s, axis=0), axis=1).sum() for s in seg]
    j = 0 if ln[0] + ln[2] > ln[1] + ln[3] else 1  # the two long sides
    front, back = (seg[j], seg[j + 2][::-1]) if dd[j] < dd[j + 2] else (seg[j + 2], seg[j][::-1])
    # stand_b expects the front running right to left seen from the track
    if cross2(front[-1] - front[0], back[len(back) // 2] - front[len(front) // 2]) >= 0:
        front, back = front[::-1], back[::-1]
    if cut:
        e = np.linalg.norm(front[-1] - wloc(cut[0])) < np.linalg.norm(front[0] - wloc(cut[0]))

        def trim(P):
            P = P[::-1] if e else P
            u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
            x = np.r_[cut[1], u[u > cut[1] + 0.5]]
            P = np.c_[np.interp(x, u, P[:, 0]), np.interp(x, u, P[:, 1])]
            return P[::-1] if e else P

        front, back = trim(front), trim(back)
    if true:  # front wall between two measured points (true metres), the back parallel to it
        f_ = np.array([local(np.array([p], float))[0] for p in true])
        f_ = f_ if np.linalg.norm(f_[0] - front[0]) < np.linalg.norm(f_[1] - front[0]) else f_[::-1]
        t_ = (f_[1] - f_[0]) / np.linalg.norm(f_[1] - f_[0])
        n_ = np.array([-t_[1], t_[0]])
        return f_, f_ + n_ * depth * (1 if n_ @ (back[len(back) // 2] - f_.mean(0)) > 0 else -1)
    if line:
        front = np.array(
            [wloc(p) for p in (line if np.linalg.norm(wloc(line[0]) - front[0]) < np.linalg.norm(wloc(line[1]) - front[0]) else line[::-1])]
        )  # its front wall by sight lines instead of the map
    return front, back


def camera_cabin(m):
    """the TV cameras' dark cabin on legs behind the tall wall on the way out of T3: open to the track, 1.7 m square, its floor 2 m up, green edges
    (four pictures cross within two pixels: pe_008-012)"""
    c, t = wloc((-418.0, 25.0)), wloc((-419.0, 31.6)) - wloc((-417.6, 17.8))
    t /= np.linalg.norm(t)
    n = np.array([-t[1], t[0]])
    n = n if (wloc((-441.4, 21.0)) - c) @ n > 0 else -n
    g = ground(*c)  # n towards the track
    B_ = lambda a0, a1, b0, b1: [c + t * a + n * b for a, b in ((a0, b0), (a1, b0), (a1, b1), (a0, b1))]
    w = 0.85
    for a in (-w, w):
        for b in (-w, w):
            m.prism("bcabin", B_(a - 0.05, a + 0.05, b - 0.05, b + 0.05), g - 0.5, g + 4.45, tile=2.0, top=False)
    m.prism("bunitroof", B_(-w, w, -w, w), g + 1.95, g + 2.08, tile=3.0, bottom=True)
    m.prism("bcabin", B_(-w - 0.1, w + 0.1, -w - 0.1, w + 0.1), g + 4.40, g + 4.55, tile=3.0, bottom=True)
    m.prism("bscreen", B_(-w, w, -w, -w + 0.06), g + 2.0, g + 4.42, tile=3.0)
    m.prism("bscreen", B_(-w, -w + 0.06, -w, w), g + 2.0, g + 4.42, tile=3.0)
    m.prism("bscreen", B_(w - 0.06, w, -w, w), g + 2.0, g + 4.42, tile=3.0)
    m.prism("bcabin", B_(-w, w, w - 0.04, w), g + 2.95, g + 3.02, tile=2.0, bottom=True)
    m.prism("bscreen", B_(-0.35, -0.30, 0.3, 0.35), g + 2.05, g + 3.2, tile=2.0)
    m.prism("bscreen", B_(-0.50, -0.15, 0.0, 0.75), g + 3.2, g + 3.6, tile=2.0, bottom=True)  # the camera on its stand


def area(q):
    return 0.5 * np.sum(q[:-1, 0] * q[1:, 1] - q[1:, 0] * q[:-1, 1])


def turn(q, k):
    """edge k has a sharp corner at both ends"""
    n = len(q)
    v = lambda i: (q[(i + 1) % n] - q[i % n]) / np.linalg.norm(q[(i + 1) % n] - q[i % n])
    return v(k - 1) @ v(k) < 0.5 and v(k) @ v(k + 1) < 0.5


# the two long stands round the outside of T11-T13: lines measured on the satellite picture, heights from pg_011-pg_033
T11_STANDS = [
    (
        [(-316.8, 670), (-340, 677.5), (-362.5, 695), (-380, 713.8), (-390, 728.8), (-393.8, 740.5)],
        [(-321, 657.5), (-345, 663.8), (-370, 681), (-388.8, 702.5), (-400, 720), (-403.8, 737.5)],
        [(-321, 645), (-350, 653.8), (-375, 668.8), (-397.5, 692.5), (-412.5, 717.5), (-418.8, 736)],
    ),
    (
        [(-400.5, 765), (-404, 787.5), (-402.5, 815), (-396, 840), (-387.5, 857.5), (-378, 870.5)],
        [(-415.5, 762.5), (-418.8, 787.5), (-417.5, 816), (-411, 845), (-402.5, 865), (-393.8, 877.5)],
        [(-426, 757.5), (-433, 787.5), (-432.5, 817.5), (-426, 847.5), (-416, 867.5), (-400, 887.5)],
    ),
]


def stands_t11(m):
    """the two stands under their red covers, a lattice stair tower behind either end of the gap (hairpin.py)"""
    W_ = lambda P: np.array([wloc(p) for p in P])
    ends = []
    TM = lambda *P: [local(np.asarray(p, float)[None])[0] for p in P]  # true metres -> the building's axes
    for (front, seats, deck_), st, bl, gt in zip(
        T11_STANDS, TM((-33, 514), (-113, 763)), (TM((-110, 516), (-152, 558)), TM((-173, 723), (-182, 658))), (None, 19.6)
    ):
        b = HP.covered(m, ground, W_(front), W_(seats), W_(deck_), 2.0, st, W_([(-397, 753)])[0], bl, gt)
        ends.append(b)
    T12B.build(m, ground, local, BASE, [(b, 1) for b in ends])
    W16.build(m, ground, local, BASE)
    # the low building in the gap between them (sprint 2024 from the air, satellite): plain pale walls that stand a metre and a half over the track's side and a storey over the low yard behind, a dark glass roof and a pale one inside its parapet
    R = np.array(TM((-159.0, 622.7), (-148.6, 625.6), (-141.1, 603.3), (-152.3, 601.0)))
    c_ = R.mean(0)
    top = 5.5 - BASE
    lo = min(ground(*p) for p in R) - 0.6
    sh_ = lambda k: [tuple(p + (c_ - p) / np.linalg.norm(c_ - p) * k) for p in R]
    m.prism("bconc", [tuple(p) for p in R], lo, top - 0.55, 6.0, top=False)
    O_, I_ = np.array(sh_(-0.05)), np.array(sh_(0.62))
    for a, b_, c, d in zip(O_, np.roll(O_, -1, 0), np.roll(I_, -1, 0), I_):
        n_ = (a + b_) / 2 - c_
        n_ = n_ / np.linalg.norm(n_)
        for q, o in (
            ([(*a, top - 0.55), (*b_, top - 0.55), (*b_, top), (*a, top)], (*n_, 0)),
            ([(*d, top - 0.55), (*c, top - 0.55), (*c, top), (*d, top)], (*-n_, 0)),
            ([(*a, top), (*b_, top), (*c, top), (*d, top)], (0, 0, 1)),
        ):
            q = q if np.cross(np.subtract(q[1], q[0]), np.subtract(q[3], q[0])) @ np.asarray(o, float) > 0 else [q[1], q[0], q[3], q[2]]
            m._quad("bhcop", *q, tile=4.0)
    k = 0.60
    P0, P1 = I_[0] + (I_[3] - I_[0]) * k, I_[1] + (I_[2] - I_[1]) * k
    [
        m.prism(key, [tuple(q) for q in Q_], top - 0.60, top - 0.32 + dz, 3.0)
        for key, Q_, dz in (("bwdark", (I_[0], I_[1], P1, P0), 0.0), ("bhcop", (P0, P1, I_[2], I_[3]), 0.06))
    ]
    for t_ in np.linspace(0.12, 0.88, 6):
        p, q = I_[0] + (P0 - I_[0]) * t_, I_[1] + (P1 - I_[1]) * t_
        e_ = (P0 - I_[0]) / np.linalg.norm(P0 - I_[0]) * 0.035
        m.prism("bsteel", [tuple(p - e_), tuple(q - e_), tuple(q + e_), tuple(p + e_)], top - 0.33, top - 0.27)  # the glass roof's bars
    a, b_ = R[3], R[0]
    d_ = (b_ - a) / np.linalg.norm(b_ - a)
    n_ = np.array([d_[1], -d_[0]])
    n_ = n_ if n_ @ (a - c_) > 0 else -n_
    gy = min(ground(*(a + n_ * 1.5)), ground(*(b_ + n_ * 1.5)))  # its back, to the yard: two steel doors, a wide shutter, high windows
    for x, w_, z0, z1, key in (
        (3.0, 1.0, 0.05, 2.15, "bsteel"),
        (6.6, 3.2, 0.05, 2.7, "bhplank"),
        (11.2, 1.0, 0.05, 2.15, "bsteel"),
        (9.3, 1.6, 3.3, 4.1, "bwdark"),
        (4.4, 1.6, 3.3, 4.1, "bwdark"),
        (14.2, 1.6, 1.3, 2.3, "bwdark"),
        (17.4, 1.6, 1.3, 2.3, "bwdark"),
    ):
        p, q = a + d_ * (x - w_ / 2), a + d_ * (x + w_ / 2)
        m.prism(key, [tuple(p), tuple(q), tuple(q + n_ * 0.05), tuple(p + n_ * 0.05)], gy + z0, gy + z1, 2.0, bottom=True)
    # the two stair towers (walk 594-606 s, sprint 2024 from the air): one stands on the first stand's deck at its very end and goes down through it, the other beside the second stand's end wall in the gap
    gap = [(b, u) for b in ends for u in (0.0, b.L[-1])]
    mid = np.mean(
        [
            b.xy(u, 0)[0]
            for b, u in sorted(
                gap,
                key=lambda q: min(
                    np.linalg.norm(q[0].xy(q[1], 0)[0] - o.xy(x, 0)[0]) for o in ends if o is not q[0] for x in (0.0, o.L[-1])
                ),
            )[:2]
        ],
        0,
    )
    for b, in_, v in ((ends[0], 3.4, 20.8), (ends[1], -4.0, 19.6)):
        u = min((0.0, b.L[-1]), key=lambda x: np.linalg.norm(b.xy(x, 0)[0] - mid))
        s = 1 if u else -1
        b0 = b.xy(u, v)[0]
        t_ = b0 - b.xy(u - s * 3.0, v)[0]
        t_ /= np.linalg.norm(t_)
        c = b0 - t_ * in_
        zg = min(ground(*c), ground(*(c + t_ * 3)), ground(*(c - t_ * 3)))
        HP.lattice_tower(m, c, t_, 18.15 - BASE - zg, zg)
        z_ = b.top
        f_ = np.array([-t_[1], t_[0]])
        f_ = f_ if f_ @ (b.xy(u, 0)[0] - b0) > 0 else -f_
        if in_ > 0:
            p = c + f_ * 3.1
            m.prism(
                "bdark",
                [tuple(p - t_ * 0.55), tuple(p + t_ * 0.55), tuple(p + t_ * 0.55 + f_ * 0.06), tuple(p - t_ * 0.55 + f_ * 0.06)],
                z_ + 0.02,
                z_ + 2.15,
            )
        else:  # the way across: a short plate with rails, a door in the tower's side
            p, q = b0 + t_ * 0.2, c - t_ * 3.08
            m.prism("bhplank", [tuple(p - f_), tuple(p + f_), tuple(q + f_), tuple(q - f_)], z_ - 0.14, z_, 2.0, bottom=True)
            m.prism(
                "bdark",
                [tuple(q - f_ * 0.55), tuple(q + f_ * 0.55), tuple(q + f_ * 0.55 - t_ * 0.06), tuple(q - f_ * 0.55 - t_ * 0.06)],
                z_ + 0.02,
                z_ + 2.15,
            )
            for e in (-1, 1):
                for h_ in (0.55, 1.05):
                    P_, Q_ = p + f_ * e, q + f_ * e
                    m.prism(
                        "bsteel",
                        [tuple(P_ - f_ * 0.025), tuple(P_ + f_ * 0.025), tuple(Q_ + f_ * 0.025), tuple(Q_ - f_ * 0.025)],
                        z_ + h_ - 0.025,
                        z_ + h_ + 0.025,
                        bottom=True,
                    )


def marquee(m, p, deg, l_=15.0, w_=9.0, eave=3.0, ridge=5.2, hip=0.0):
    """a white event tent with a gabled roof (the row in front of the paddock, pe_072-082)"""
    c = wloc(p)
    q = wloc((p[0] + np.cos(np.radians(deg)), p[1] + np.sin(np.radians(deg)))) - c
    t = q / np.linalg.norm(q)
    n = np.array([-t[1], t[0]])
    g = ground(*c)
    C4 = [c + t * a + n * b for a, b in ((-l_ / 2, -w_ / 2), (l_ / 2, -w_ / 2), (l_ / 2, w_ / 2), (-l_ / 2, w_ / 2))]
    m.prism("bmembrane_top", C4, g - 0.5, g + eave, tile=4.0, top=False)
    P = lambda a, b, z: np.r_[c + t * a + n * b, z]
    e = 0.35
    L2, W2 = l_ / 2 + e, w_ / 2 + e
    z0, z1 = g + eave - 0.08, g + ridge

    def face(V, N_):
        V = np.array(V)
        N_ = np.array(N_, float)
        N_ /= np.linalg.norm(N_)
        F = np.array([[0, k, k + 1] for k in range(1, len(V) - 1)])
        if np.cross(V[1] - V[0], V[2] - V[0]) @ N_ < 0:
            F = F[:, [0, 2, 1]]
        m.add("bmembrane_top", V, np.tile(N_, (len(V), 1)), V[:, :2] / 4.0, F)

    for s_ in (-1, 1):
        face([P(-L2, s_ * W2, z0), P(L2, s_ * W2, z0), P(L2 - hip, 0, z1), P(-L2 + hip, 0, z1)], np.r_[n * s_ * (z1 - z0), W2])
        if hip:
            face([P(s_ * L2, -W2, z0), P(s_ * L2, W2, z0), P(s_ * (L2 - hip), 0, z1)], np.r_[t * s_ * (z1 - z0), hip])
        else:
            face([P(s_ * l_ / 2, -w_ / 2, z0), P(s_ * l_ / 2, w_ / 2, z0), P(s_ * l_ / 2, 0, z1 - 0.1)], np.r_[t * s_, 0])


def tv_wall(m, c, deg, L_=5.7, D_=2.1, z=0.6, top=5.65):
    """a race weekend's video wall, switched off (walk 844-848 and 952 s, helicopter 2024 from above): two thin black screens set in a V, each hung on its own grey scaffold, open between them and at the top, closed at the wide end by
    a lattice; ballast and feet under it, a green sheet over its cases inside. Middle, direction and size fitted to its three visible edges in 14 frames (ph_004-011, ph_036-048)"""
    a = wloc(c)
    t = wloc((c[0] + 10 * np.cos(np.radians(deg)), c[1] + 10 * np.sin(np.radians(deg)))) - a
    t /= np.linalg.norm(t)
    n = np.array([-t[1], t[0]])
    g = ground(*a)
    H_ = L_ / 2
    w = lambda l: D_ / 2 + 0.42 * l / H_
    P = lambda l, d: a + t * l + n * d
    k = lambda key, l, d, r, z0, z1, **q: m.prism(
        key, [P(l - r, d - r), P(l + r, d - r), P(l + r, d + r), P(l - r, d + r)], g + z0, g + z1, tile=2.0, **q
    )

    def bar(l0, d0, l1, d1, z_, r=0.035):
        e = P(l1, d1) - P(l0, d0)
        e /= np.linalg.norm(e)
        f = np.array([-e[1], e[0]]) * r
        m.prism("btframe", [P(l0, d0) - f, P(l1, d1) - f, P(l1, d1) + f, P(l0, d0) + f], g + z_ - r, g + z_ + r, tile=2.0, bottom=True)

    for s in (-1, 1):
        m.prism(
            "bblk",
            [P(-H_, s * w(-H_)), P(H_, s * w(H_)), P(H_, s * (w(H_) - 0.12)), P(-H_, s * (w(-H_) - 0.12))][::s],
            g + z,
            g + top,
            tile=2.5,
            bottom=True,
        )
        m.prism(
            "bgarwall",
            [
                P(-H_ + 0.04, s * (w(-H_) - 0.125)),
                P(H_ - 0.04, s * (w(H_) - 0.125)),
                P(H_ - 0.04, s * (w(H_) - 0.15)),
                P(-H_ + 0.04, s * (w(-H_) - 0.15)),
            ][::s],
            g + z + 0.04,
            g + top - 0.04,
            tile=2.5,
            bottom=True,
        )  # their backs are plain grey sheet (race laps 1 and 12 of 2024 from the air)
        L6 = np.linspace(-H_ + 0.08, H_ - 0.08, 7)
        for l in L6:
            k("btframe", l, s * (w(l) - 0.20), 0.045, z - 0.45, top + 0.04)
        for l in L6[1::2]:
            k("btframe", l, s * (w(l) - 0.52), 0.035, 0.1, top - 0.1)
        for q in np.linspace(z + 0.05, top, 7):
            bar(-H_, s * (w(-H_) - 0.24), H_, s * (w(H_) - 0.24), q)
        for q in np.linspace(z + 0.6, top - 0.1, 4):
            bar(L6[1], s * (w(L6[1]) - 0.52), L6[5], s * (w(L6[5]) - 0.52), q, 0.028)
            [bar(l, s * (w(l) - 0.24), l, s * (w(l) - 0.52), q, 0.025) for l in L6[1::2]]
        for l in (-H_ + 0.5, 0.0, H_ - 0.5):
            bar(l, s * (w(l) + 0.55), l, 0.0, 0.09, 0.09)
        m.prism(
            "bconc",
            [
                P(-H_ + 0.7, s * (w(0) + 0.20)),
                P(H_ - 0.7, s * (w(0) + 0.20)),
                P(H_ - 0.7, s * (w(0) + 0.58)),
                P(-H_ + 0.7, s * (w(0) + 0.58)),
            ][::s],
            g + 0.02,
            g + 0.42,
            tile=2.0,
        )
    for l in (-H_ + 0.08, 0.0, H_ - 0.08):  # beams across the top, one half way up
        for q in (top - 0.05, top - 0.42) if l else (top - 0.05,):
            bar(l, -w(l) + 0.2, l, w(l) - 0.2, q)
    for l, nv, nh in ((H_ - 0.05, 5, 9), (-H_ + 0.05, 3, 6)):  # the lattice over the wide end, a wider one over the other
        for d in np.linspace(-w(l) + 0.2, w(l) - 0.2, nv):
            k("btframe", l, d, 0.028, 0.1, top)
        for q in np.linspace(0.35, top - 0.5, nh):
            bar(l, -w(l) + 0.16, l, w(l) - 0.16, q, 0.022)
    m.prism("bgsign", [P(H_ - 1.75, -0.62), P(H_ - 0.30, -0.80), P(H_ - 0.22, 0.72), P(H_ - 1.60, 0.55)], g + 0.0, g + 0.62, tile=2.0)
    m.prism("bgsign", [P(H_ - 1.45, -0.30), P(H_ - 0.72, -0.42), P(H_ - 0.66, 0.40), P(H_ - 1.35, 0.30)], g + 0.62, g + 0.98, tile=2.0)


def tex_tvpic():
    """what the video wall shows: the wordmark on magenta"""
    im = Image.open(BRAND / "lc_lockup_magenta.png").convert("RGB")
    O_ = Image.new("RGB", (768, 672), im.getpixel((8, 8)))
    w = 720
    h = int(im.height * w / im.width)
    O_.paste(im.resize((w, h), 3), (24, (672 - h) // 2))
    return png(O_)


_GPC = []


_ROADS = []


def off_road(i, gap=1.2):
    """the outline moved off the roads and clear of its neighbours by the shortest way (the map and our roads come from different pictures)"""
    q = way(i)
    if not _ROADS:
        from shapely import wkt, affinity, prepare

        N = json.loads((V2 / "out/roads2d.json").read_text())
        _ROADS.append(FR.mgeom(wkt.loads(N["network"])).buffer(0))
        prepare(_ROADS[0])
    from shapely import affinity

    P_ = Polygon_(O + q[:, :1] * E + q[:, 1:2] * L).buffer(0)
    if not P_.buffer(gap * 0.5).intersects(_ROADS[0]):
        return q
    for d in np.arange(0.5, 16.1, 0.5):
        for a in np.linspace(0, 2 * np.pi, 25)[:-1]:
            v = np.array([np.cos(a), np.sin(a)]) * d
            if not affinity.translate(P_, *v).buffer(gap).intersects(_ROADS[0]):
                print(f"   hut {i} moved {d:.1f} m off the road")
                return q + np.array([v @ E, v @ L])
    print(f"   hut {i}: no place beside the road, left out")
    return None


def near_ids(pts, r_=4.0):
    return {i for i, w in OSM.items() for p in pts if w["tags"].get("building") and np.hypot(*(way(i)[:-1].mean(0) - wloc(p))) < r_}


def hut(m, i, h):
    """an ordinary building: what it is and looks like is in houses.py"""
    q = off_road(i)
    if q is not None:
        HS.build(sys.modules[__name__], m, i, q, h)


def wloc(p):
    """working-frame point -> local"""
    return local(FR.to_m(np.asarray(p, float)[None]))[0]


def tex_timing(W_=512, H=1440):
    """the face of a timing tower: a header, then twenty rows, a grey column with the places on the left and a red field on the right (own layout, no real names)"""
    im = Image.new("RGB", (W_, H), (24, 26, 32))
    d = ImageDraw.Draw(im)
    f = ImageFont.truetype("DejaVuSans-Bold.ttf", 46)
    r = np.random.default_rng(77)
    x = int(W_ * 0.44)
    d.rectangle((0, 0, W_, 92), fill=(40, 42, 50))
    d.text((26, 18), "LAP 12", font=f, fill=(236, 236, 236))
    h = (H - 100) / 20
    for k in range(20):
        y = 96 + k * h
        d.rectangle((12, y + 3, x - 4, y + h - 4), fill=(126, 130, 138))
        d.rectangle((x, y + 3, W_ - 12, y + h - 4), fill=(200, 24, 34))
        d.text((x / 2, y + h / 2), str(k + 1), font=f, fill=(246, 246, 246), anchor="mm")
        d.text(
            (W_ - 26, y + h / 2), "LEADER" if k == 0 else f"+{k * 1.9 + r.uniform(0, 1.6):.1f}", font=f, fill=(250, 236, 236), anchor="rm"
        )
    return png(im)


def timing_tower(m, p, face, s_=4.0, h=13.2):
    """the timing tower inside Turn 12 on the track walk (536-556 s): a dark grey steel frame 4 m wide and 13 m high, black screens switched off on every side in rows, an open bay under its lid"""
    c = wloc(p)
    q = wloc(face) - c
    a = np.arctan2(q[1], q[0])
    g = ground(*c)
    u = np.array([np.cos(a), np.sin(a)])
    v = np.array([-u[1], u[0]])
    sq = lambda x, y, w_: [c + u * (x + i) + v * (y + j) for i, j in ((-w_, -w_), (w_, -w_), (w_, w_), (-w_, w_))]
    e = s_ / 2 - 0.12
    m.prism("btframe", sq(0, 0, s_ / 2 + 0.35), g - 0.4, g + 0.25, tile=2.0)
    m.prism("btframe", sq(0, 0, s_ / 2 + 0.1), g + h - 0.25, g + h, tile=2.0, bottom=True)
    for x in (-e, e):
        for y in (-e, e):
            m.prism("btframe", sq(x, y, 0.13), g - 0.4, g + h, tile=2.0)
    for k in range(4):
        n = [u, v, -u, -v][k]
        t = np.array([-n[1], n[0]])
        o = c + n * e
        w_ = e - 0.12
        R = lambda d0, d1, x0=-w_, x1=w_: [o + t * x0 + n * d0, o + t * x1 + n * d0, o + t * x1 + n * d1, o + t * x0 + n * d1]
        for j in range(10):
            z0 = 0.55 + j * 1.0
            m.prism("bblk", R(-0.05, 0.12), g + z0 + 0.04, g + z0 + 0.96, tile=2.0, bottom=True)  # a row of screens, a gap, the next row
        for z in (0.40, 10.62, h - 1.0):
            m.prism("btframe", R(-0.08, 0.08), g + z, g + z + 0.12, tile=2.0, bottom=True)
        m._quad(
            "btframe",
            (*(o - t * w_ - n * 0.02), g + 10.75),
            (*(o - t * (w_ - 0.14) - n * 0.02), g + 10.75),
            (*(o + t * w_ - n * 0.02), g + h - 1.0),
            (*(o + t * (w_ - 0.14) - n * 0.02), g + h - 1.0),
        )
        m._quad(
            "btframe",
            (*(o - t * (w_ - 0.14) - n * 0.02), g + 10.75),
            (*(o - t * w_ - n * 0.02), g + 10.75),
            (*(o + t * (w_ - 0.14) - n * 0.02), g + h - 1.0),
            (*(o + t * w_ - n * 0.02), g + h - 1.0),
        )


def green_sign(m, a, b, side, d_=2.0, z0=0.35, z1=3.0):
    """the long green sign behind T4's outer wall (walk 2024, 178-214 s): two flat boxes back to back, the badge and the name twice on each long face, on three posts"""
    a, b, k = wloc(a), wloc(b), wloc(side)
    t = (b - a) / np.linalg.norm(b - a)
    n = np.array([-t[1], t[0]])
    n = n if (k - a) @ n > 0 else -n
    g = ground(*((a + b) / 2))
    L_ = float(np.linalg.norm(b - a))
    for o, f in ((n * (d_ / 2 - 0.25), n), (-n * (d_ / 2 - 0.25), -n)):
        m.prism("bgsign", [a + o - n * 0.25, b + o - n * 0.25, b + o + n * 0.25, a + o + n * 0.25], g + z0, g + z1, tile=4.0, bottom=True)
        r = np.array([-f[1], f[0]])
        for x in (0.25, 0.75):
            c = a + t * L_ * x + o + f * 0.27
            w_ = L_ * 0.25
            za, zb = g + z0 + 0.02, g + z1 - 0.02
            m._quad(
                "bgsignart",
                (*(c - r * w_), za),
                (*(c + r * w_), za),
                (*(c + r * w_), zb),
                (*(c - r * w_), zb),
                [(0, 1), (1, 1), (1, 0), (0, 0)],
            )
    for x in (0.08, 0.5, 0.92):
        c = a + t * L_ * x
        m.prism(
            "btruss",
            [c + t * i + n * j for i, j in ((-0.08, -d_ / 2 + 0.1), (0.08, -d_ / 2 + 0.1), (0.08, d_ / 2 - 0.1), (-0.08, d_ / 2 - 0.1))],
            g - 0.4,
            g + z0 + 0.02,
            tile=2.0,
        )


def lane_sign(m, a, b, z0, z1, posts=(0.0, 1.0), low=None):
    """a dark sign beam over a pit lane, a to b (local), on square posts at the given fractions of its length; our lockup on both faces.
    The one over the entry stands on two posts (pole lap s 5300-5380), the one over the exit hangs from one post on the pit wall's platform (s 240-280)"""
    a, b = np.asarray(a, float), np.asarray(b, float)
    L_ = float(np.linalg.norm(b - a))
    t = (b - a) / L_
    n = np.array([-t[1], t[0]])
    g = max(ground(*a), ground(*b))
    R = lambda u, v, w0, w1: [a + t * u + n * w0, a + t * v + n * w0, a + t * v + n * w1, a + t * u + n * w1]
    if low:
        m.prism("bnavy", R(-0.25, L_ / 2, -0.22, 0.22), g + z0, g + z1, tile=4.0, bottom=True)
        m.prism(
            "bnavy", R(L_ / 2, L_ + 0.25, -0.22, 0.22), g + z0, g + z1 - low, tile=4.0, bottom=True
        )  # two panels side by side, the far one a little lower
    else:
        m.prism("bnavy", R(-0.25, L_ + 0.25, -0.22, 0.22), g + z0, g + z1, tile=4.0, bottom=True)
    m.prism("btruss", R(-0.25, L_ + 0.25, -0.26, 0.26), g + z0 - 0.07, g + z0, tile=2.0, bottom=True)
    for f in posts:
        u = f * L_
        q = a + t * u
        m.prism("bdark", R(u - 0.25, u + 0.25, -0.25, 0.25), ground(*q) - 0.4, g + z1 + 0.10, tile=3.0)
        m.prism("btruss", R(u - 0.42, u + 0.42, -0.42, 0.42), ground(*q) - 0.4, ground(*q) + 0.12, tile=2.0)
    k = z1 - z0
    w_ = min(L_ * 0.40, k * 1.45)
    hz = w_ / 3.357
    c0 = a + t * L_ / 2
    z = g + (z0 + z1) / 2
    for f in (n, -n):
        r = np.array([-f[1], f[0]])
        c = c0 + f * 0.24
        m._quad(
            "bnavylogo",
            (*(c - r * w_), z - hz),
            (*(c + r * w_), z - hz),
            (*(c + r * w_), z + hz),
            (*(c - r * w_), z + hz),
            [(0, 1), (1, 1), (1, 0), (0, 0)],
        )


def wall_arm(m, x, y0, y1, h=4.75):
    """the mast behind the left wall with an arm over the lawn and a small board under its end (grid walk 2026, 9:03-9:08; pole lap s 5390-0 gives its place and height)"""
    g = ground(x, y0)
    m.prism("bsteel", ring((x, y0), 0.09, 0.0, 11)[:-1, :2], g - 0.4, g + h + 1.15, tile=2.0)
    m.box("bsteel", x - 0.05, x + 0.05, y1, y0, g + h - 0.05, g + h + 0.05, tile=2.0, bottom=True)
    for k in (0.45, 0.95):  # the two stays
        a, b = np.array([x, y0, g + h + 1.10]), np.array([x, y0 + (y1 - y0) * k, g + h + 0.05])
        d = (b - a) / np.linalg.norm(b - a)
        for u in ((1.0, 0.0, 0.0), tuple(np.cross(d, (1.0, 0.0, 0.0)))):
            o = np.array(u) * 0.015
            m._quad("bsteel", tuple(a - o), tuple(a + o), tuple(b + o), tuple(b - o), [(0, 0), (1, 0), (1, 1), (0, 1)])
            m._quad("bsteel", tuple(b - o), tuple(b + o), tuple(a + o), tuple(a - o), [(0, 0), (1, 0), (1, 1), (0, 1)])
    m.box("bbanner", x - 0.03, x + 0.03, y1 + 0.05, y1 + 2.15, g + h - 0.55, g + h - 0.12, tile=2.1, bottom=True)


def control_tower(m, i):
    """the white tower west of T8 (off the 2024 walk, 396-412 s): a rectangular shaft with small windows, a round drum with a grey-green
    glass band between two pale rings, a small plain block with aerials on top and a mast. The mapped outline's round part only gives the low annex."""
    c = wloc((-295.5, 544.5))
    g = ground(*c)
    u = wloc((-294.5, 544.5)) - c
    u /= np.linalg.norm(u)
    v = np.array([-u[1], u[0]])
    v = v if (wloc((-295.5, 545.5)) - c) @ v > 0 else -v
    at = lambda x, y: c + u * x + v * y
    rect = lambda a, b, x=0.0, y=0.0: [
        at(x - a / 2, y - b / 2),
        at(x + a / 2, y - b / 2),
        at(x + a / 2, y + b / 2),
        at(x - a / 2, y + b / 2),
    ]
    m.prism(
        "bwall",
        [wloc(p) for p in ((-303.0, 529.5), (-294.5, 529.5), (-294.5, 549.0), (-303.0, 549.0))],
        g - 1.0,
        g + 4.2,
        tile=6.0,
        topkey="broof2",
    )
    m.prism(
        "bpanel",
        [wloc(p) for p in ((-303.3, 529.2), (-294.2, 529.2), (-294.2, 549.3), (-303.3, 549.3))],
        g + 4.2,
        g + 4.6,
        tile=6.0,
        topkey="broof2",
        bottom=True,
    )
    m.prism("bplain", rect(8.6, 6.4), g - 0.5, g + 15.4, tile=5.0)
    for k in range(5):  # the stair's small windows, on all four sides
        z = g + 4.9 + 2.05 * k
        for x, y, a, b in (
            (-1.6, 3.2, 1.1, 0.08),
            (1.6, 3.2, 1.1, 0.08),
            (-1.6, -3.2, 1.1, 0.08),
            (1.6, -3.2, 1.1, 0.08),
            (4.3, 0.0, 0.08, 1.1),
            (-4.3, 0.0, 0.08, 1.1),
        ):
            m.prism("bdark", rect(a, b, x, y), z, z + 0.62, top=True, bottom=True)
    lathe(m, "bdrum", c, [(3.2, g + 15.1), (6.3, g + 15.3), (7.05, g + 15.75), (7.2, g + 16.1), (7.2, g + 17.0), (6.95, g + 17.05)], 49)
    lathe(m, "bdrumglass", c, [(6.95, g + 17.05), (6.95, g + 19.6)], 49, tile=5.4)
    lathe(m, "bdrum", c, [(6.95, g + 19.6), (7.25, g + 19.65), (7.25, g + 21.05), (7.05, g + 21.05), (7.05, g + 20.65)], 49)
    lathe(m, "bconc", c, [(7.05, g + 20.65), (0.05, g + 20.7)], 49)
    m.prism("bplain", rect(5.2, 4.2), g + 20.6, g + 23.9, tile=5.0, topkey="broof2")
    m.prism("bplain", rect(5.0, 6.1, -5.6, 1.65), g - 0.5, g + 23.7, tile=5.0, topkey="broof2")
    m.prism(
        "bpanel", rect(5.3, 6.4, -5.6, 1.65), g + 23.7, g + 23.95, tile=5.0, topkey="broof2", bottom=True
    )  # the stair core stands out of the drum on the west side and runs up to the block (walk 276-284 s)
    for k in range(8):
        m.prism("bdark", rect(0.08, 0.7, -8.1, 1.65), g + 3.6 + 2.45 * k, g + 4.7 + 2.45 * k, top=True, bottom=True)
    m.prism("bpanel", rect(5.5, 4.5), g + 23.9, g + 24.15, tile=5.0, topkey="broof2", bottom=True)
    for x, y in ((0.9, 2.12), (0.9, -2.12)):
        m.prism("bdark", rect(1.3, 0.06, x, y), g + 22.4, g + 22.9, top=True, bottom=True)
    for x, y in ((-2.2, -1.7), (2.2, -1.7), (2.2, 1.7), (-2.2, 1.7), (-7.6, -0.9), (-7.6, 4.2)):
        lathe(
            m, "bcolumn", at(x, y), [(0.04, g + 23.0), (0.04, g + 24.5), (0.13, g + 24.5), (0.13, g + 25.9), (0.02, g + 25.95)], 8
        )  # aerials on the block ...
    for a in np.linspace(0, 2 * np.pi, 13)[:-1] + 0.2:
        p = c + (u * np.cos(a) + v * np.sin(a)) * 6.95
        lathe(
            m, "bcolumn", p, [(0.03, g + 20.6), (0.03, g + 21.4), (0.11, g + 21.4), (0.11, g + 22.6), (0.02, g + 22.65)], 7
        )  # ... and round the drum's edge
    lathe(m, "bcolumn", c, [(0.24, g + 24.1), (0.20, g + 28.5), (0.12, g + 28.6), (0.10, g + 31.0), (0.04, g + 31.1), (0.03, g + 33.0)], 9)


def screen(m, p, face, w_=10.0, h=5.6, z=1.6, step=False):
    """a race-week video wall on its trailer, seen from behind: black panels, truss, legs (pf_061-071, pg_013). face: what it looks at"""
    c = wloc(p)
    n = wloc(face) - c
    n /= np.linalg.norm(n)
    t = np.array([-n[1], n[0]])
    g = ground(*c)
    R = lambda a, b, y0, y1: [c + t * a + n * y0, c + t * b + n * y0, c + t * b + n * y1, c + t * a + n * y1]
    m.prism("bscreen", R(-w_ / 2, w_ / 2, -0.35, 0.35), g + z, g + z + h, tile=2.5, bottom=True)
    if step:
        m.prism("bscreen", R(-w_ / 2 - 2.6, -w_ / 2, -0.30, 0.30), g + z, g + z + h * 0.80, tile=2.5, bottom=True)
    for a in np.linspace(-w_ / 2 + 0.6, w_ / 2 - 0.6, 4):
        m.prism("btruss", R(a - 0.12, a + 0.12, -0.62, -0.38), g - 0.4, g + z + h * 0.96, tile=2.0)
    m.prism("btruss", R(-w_ / 2, w_ / 2, -1.3, 1.1), g + 0.45, g + 1.05, tile=2.0, bottom=True)
    for a in (-w_ / 3, w_ / 3):
        m.prism("btruss", R(a - 0.5, a + 0.5, -1.1, 0.9), g - 0.4, g + 0.45, tile=2.0)


# the tall concrete wall between T1's outer service road and T3: line = the inner edge of its shadow on SkySat, its
# south end checked with five onboard frames (pd_033-037: within 4 m), heights from pd_037 (2.9 m over the car) and race_015 /
# tour_047 (a little over the 4.5 m fence in front of it)
TALL = FR.TALL
TALL_TOP = [
    (0.0, 3.3),
    (0.05, 3.9),
    (0.13, 5.1),
    (0.19, 5.8),
    (0.27, 6.4),
    (0.38, 7.0),
    (0.47, 7.4),
    (0.56, 7.8),
    (0.66, 8.2),
    (0.75, 8.5),
    (0.85, 8.8),
    (1.0, 8.9),
]  # u along the wall, m above the T3 level: a parapet a good metre over the road behind it (walk 158-174 s: 8 m over T3 where it curves away)


def tall_wall(m):
    from scipy.interpolate import splprep, splev

    Q = np.array(TALL)
    k, _ = splprep(Q.T, s=len(Q) * 0.15)
    D = np.array(splev(np.linspace(0, 1, 2000), k)).T
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(D, axis=0), axis=1))]
    n_ = int(u[-1] / 1.5)
    q = np.linspace(0, u[-1], n_ + 1)
    C_ = np.c_[np.interp(q, u, D[:, 0]), np.interp(q, u, D[:, 1])]
    c = local(FR.to_m(C_))
    T_ = np.gradient(c, axis=0)
    T_ /= np.linalg.norm(T_, axis=1, keepdims=True)
    N_ = np.c_[T_[:, 1], -T_[:, 0]]
    z3 = float(FR.height(FR.to_m(np.array([(-441.0, 10.0)])))[0]) - BASE
    top = z3 + np.interp(q / u[-1], *np.array(TALL_TOP).T)
    top = np.maximum(
        top, np.maximum([ground(*(a + b * 0.9)) for a, b in zip(c, N_)], [ground(*(a - b * 0.9)) for a, b in zip(c, N_)]) + 0.35
    )  # always a kerb above the T1 side's ground
    lo = np.minimum([ground(*(a + b * 1.0)) for a, b in zip(c, N_)], [ground(*(a - b * 1.0)) for a, b in zip(c, N_)]) - 0.6
    h = 0.22
    # which side is T3's? the wall's outside: away from T1's centre
    t1 = wloc((-550.0, 0.0))
    sg = 1.0 if ((c - t1) * N_).sum(1).mean() > 0 else -1.0
    a, b = c + N_ * h * sg, c - N_ * h * sg
    tile = 4.0

    def sheet(key, p, z0, z1, out, uv=None):
        P = np.stack([np.c_[p, z0], np.c_[p, z1]], 1)
        UV = np.stack([np.c_[q / tile, -z0 / tile], np.c_[q / tile, -z1 / tile]], 1) if uv is None else uv
        du = np.gradient(P, axis=0)
        nn = np.cross(du, np.gradient(P, axis=1))
        m.grid(key, P, UV, flip=bool((nn[:, 0, :2] * out).sum(1).mean() < 0))

    sheet("bconcw", a, lo, top, N_ * sg)
    sheet("bconcw", b, lo, top, -N_ * sg)
    sheet(
        "bconcw", c - N_ * h * 0.9 * sg, lo, top - 0.05, N_ * sg
    )  # the third one is inside the wall: it throws the shadow, or a bright line of sun shows along the foot
    P = np.stack([np.c_[a, top], np.c_[b, top]], 1)
    nn = np.cross(np.gradient(P, axis=0), np.gradient(P, axis=1))
    m.grid("bconcw", P, np.stack([np.c_[q / tile, 0 * q], np.c_[q / tile, 0 * q + 0.11]], 1), flip=bool(nn[..., 2].mean() < 0))
    for x in np.arange(5.8, u[-1] - 2.0, 5.8):  # the joints between the poured panels, on both faces
        k = int(np.argmin(np.abs(q - x)))
        d = T_[k] * 0.018
        for p_, o_ in ((a, N_ * sg), (b, -N_ * sg)):
            e_ = p_[k] + o_[k] * 0.004
            f_ = np.cross(np.r_[d, 0], (0, 0, 1))[:2] @ o_[k] > 0
            g_, h_ = (e_ - d, e_ + d) if f_ else (e_ + d, e_ - d)
            m._quad("bconcj", (*g_, lo[k]), (*h_, lo[k]), (*h_, top[k] - 0.01), (*g_, top[k] - 0.01), tile=4.0)
    for i in (0, -1):  # the two blunt ends
        for r in ((a, b), (b, a)):
            m._quad("bconcw", (*r[0][i], lo[i]), (*r[1][i], lo[i]), (*r[1][i], top[i]), (*r[0][i], top[i]), tile=tile)


def _clear():
    b = io.BytesIO()
    Image.new("RGBA", (4, 4), (120, 110, 70, 0)).save(b, "PNG")
    return b.getvalue()


def bank_crowd(m):
    """the spectators on the grass banks: packed beside the T15 stand, thinner round the rest of T14, loose groups along the back straight and T13; a sheet nobody sees on the viewing slope,
    the game's own crowd sits down on every surface whose material is called seats"""
    import banks as BK

    r = np.random.default_rng(14)
    lap = FR.to_m(np.array(json.loads((V2 / "out/roads2d.json").read_text())["roads"]["GP"]["centre"], float)[:, :2])
    from scipy.spatial import cKDTree

    tr = cKDTree(lap)
    for nm, share in (
        ("T14", ((0, 0.9), (0.25, 0.85), (0.40, 0.35), (0.75, 0.25), (1, 0.6))),
        ("T13", ((0, 0.55), (0.12, 0.30), (0.35, 0.10), (0.8, 0.22), (1, 0.10))),
        ("L", ((0, 0.25), (1, 0.35))),
    ):
        if not any(q["name"] == nm for q in BK.mounds()):
            continue
        V, T, hr, k, u, dc = BK.slopes(nm)
        q = V[T].mean(1)[:, :2]
        i = tr.query(q)[1]
        face = ((lap[i] - q) * k[:, :2]).sum(1) > 0.01
        ed = np.max(np.linalg.norm(V[T][:, [0, 1, 2], :2] - V[T][:, [1, 2, 0], :2], axis=2), axis=1)
        keep = face & (ed < 6) & (hr > 0.45) & (dc > 1.6) & (k[:, 2] > 0.75) & (r.random(len(T)) < np.interp(u, *np.array(share).T))
        F = T[keep]
        if not len(F):
            continue
        P = np.c_[(V[:, :2] - O) @ E, (V[:, :2] - O) @ L, V[:, 2] - BASE + 0.02]
        Q = P[F].reshape(-1, 3)
        n = len(Q)
        m.add("seat_bank", Q, [[0, 0, 1]] * n, np.zeros((n, 2)), np.arange(n).reshape(-1, 3))
        print(f"  bank crowd {nm}: {len(F)} triangles")
    F = BSD.foot()
    if F is None:
        return
    # and outside T5-T6, where they stand along the trodden way behind the fence, two to four deep (sprint 2024 from the air)
    L_, n_, u, _ = F
    w = (
        np.interp(L_[:, 1], (92.0, 125.0, 300.0, 340.0), (0.25, 0.85, 0.85, 0.2))
        * (L_[:, 0] < -375.0)
        * (L_[:, 1] > 92.0)
        * (L_[:, 1] < 340.0)
    )
    e = np.array([8.4, 10.4, 12.4, 14.4])
    G_ = L_[:, None] + n_[:, None] * e[None, :, None]
    Z = FR.height(G_.reshape(-1, 2)).reshape(len(L_), -1)
    c = 0
    for i in range(len(L_) - 1):
        for j in range(3):
            if r.random() > w[i] * (1.0, 1.0, 0.55)[j]:
                continue
            q = [
                np.r_[(G_[a, b] - O) @ E, (G_[a, b] - O) @ L, Z[a, b] - BASE + 0.02]
                for a, b in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))
            ]
            q = q if np.cross(q[1] - q[0], q[3] - q[0])[2] > 0 else q[::-1]
            m.add("seat_bank", np.array(q), [[0, 0, 1]] * 4, np.zeros((4, 2)), [[0, 1, 2], [0, 2, 3]])
            c += 1
    print(f"  people outside T5-T6: {c} squares of 2 m")


def _lap():
    import ground as GND

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, *_ = GND._frame(N, "GP")
    return local(FR.to_m(np.asarray(C)))[::3]


LAP = _lap()

T14_FRONT = (
    (377.21, 38.65),
    (529.01, -198.95),
)  # the front wall under the T14 stand: thirteen points of its foot in the race helicopter's lap 1 frame of 2024
NO_HUT = {*near_ids(((-402.0, 678.0), (-442.0, 810.0))), "156974505"}  # the plan shows road there, and no hut
LOWHUT = (((-230.0, 850.0), 215.0), ((-20.0, 760.0), 130.0), ((575.0, -290.0), 160.0), ((-700.0, 600.0), 170.0))


def build(crowd=True):
    m = Mesh()
    crowd and bank_crowd(m)
    MST.build(m, sys.modules[__name__])
    T1S.build(m, ground, t1_ring())
    RW.build(sys.modules[__name__], m)
    FRT.build(sys.modules[__name__], m)
    UP.build(sys.modules[__name__], m)
    SUR.build(sys.modules[__name__], m)
    __import__("station").build(sys.modules[__name__], m)
    TSD.build(sys.modules[__name__], m)
    DEP.build(sys.modules[__name__], m)
    LK.build(sys.modules[__name__], m)
    P24.build(sys.modules[__name__], m)
    BSD.build(sys.modules[__name__], m)
    GDN.build(sys.modules[__name__], m)
    HP.stand(
        m,
        ground,
        *stand_lines("156346102", cut=((526, -205), 3.1), line=T14_FRONT),
        3.45,
        10.8,
        5,
        pale=True,
        poles=(6.3, 25.4),
        way=-1,
        open_start=12.7,
        landing=dict(v=12.7, e=9.0, far=True, aerials=False, foot=False),
    )
    HP.stand(
        m,
        ground,
        *stand_lines("156346098", true=((552.37, -145.45), (728.80, -385.23)), depth=21.2),
        2.5,
        10.8,
        9,
        open_end=12.7,
        niches=True,
        landing=dict(v=17.1, e=14.0),
        way=1,
        bays=(
            (0.65, 0.55),
            (-0.35, -0.95),
            (-1.0, -0.75),
            (0.25, 0.1),
            (0.6, 0.55),
            (-0.75, -0.3),
            (0.15, -0.85),
            (-0.4, 0.3),
            (0.45, 0.5),
            (-0.9, -0.6),
            (0.1, 0.35),
            (0.55, -0.5),
        ),
    )
    for i, w in OSM.items():
        t = w["tags"]
        if t.get("building:part") == "roof" and t.get("height") in ("19", "23.5"):
            umbrella(m, i, t["height"])
        elif t.get("building") == "yes" and t.get("height") == "5.5":
            continue  # the houses on the pond: lake.py
    lap_d = lambda i: float(np.min(np.linalg.norm(LAP - way(i)[:-1].mean(0), axis=1)))
    for i, w in OSM.items():
        t = w["tags"]
        if t.get("building") == "grandstand" and "name:en" not in t:
            continue  # the mapped row of eleven at T11-T13 is gone: stands_t11
        elif i == "329189203":
            control_tower(m, i)
        elif t.get("building") in ("yes", "industrial") and "height" not in t and lap_d(i) < 1100:
            if i == "156346097":  # the low building right of the drum at T16 (ph_061-069)
                continue  # airbase.py
            if i == "156974495":
                continue  # nothing white stands outside T14 (ph_017-025)
            a = abs(area(way(i)))
            low = i in (
                "164317417",
                "164317393",
                "164317423",
                "157211254",
                "157211255",
                "157211256",
            )  # behind T8: they stay under the wall's fence (pf_001-013)
            c_ = way(i)[:-1].mean(0)
            far_ = lap_d(i) < 210 and any(
                np.hypot(*(c_ - wloc(p))) < r_ for p, r_ in LOWHUT
            )  # hidden behind the banks at T13 and T14 (pg_029-045, ph_017-026)
            far_ = far_ or Polygon_([wloc(p) for p in ((-1200, 720), (-330, 800), (-330, 1700), (-1200, 1700))]).buffer(0).contains(
                Point_(*c_)
            )  # nothing white on the T6 horizon (pe_037-049)
            if i in NO_HUT or i in BSD.PAVILIONS:
                continue
            hut(m, i, 3.0 if far_ else 4.2 if a < 420 or low else 7.5 if a < 1300 else 11.0)
    timing_tower(m, (-184.5, 803.0), (-124.5, 773.0))
    green_sign(m, (-587.2, 284.6), (-576.6, 290.9), (-575.6, 276.0))
    stands_t11(m)
    w_ = lambda *p: tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC))
    tv_wall(m, w_(706.4, -262.5), 128.3)
    tv_wall(
        m, w_(618.9, -140.7), 128.4
    )  # beside T15 and before T16, facing the stand across the track (pg_078-086, ph_006-008, ph_036-050)
    camera_cabin(m)
    wall_arm(m, 116.0, 15.6, 10.6)
    lane_sign(
        m, *local(np.array([(307.25, -108.47), (301.55, -99.53)])), 6.0, 8.2
    )  # square across the pit entry, a leg behind each wall (walk 2024, 1026 s)
    tall_wall(m)
    import airbase

    airbase.build(__import__("sys").modules[__name__], m)
    return m


def footprints(cache=V2 / "out/footprints.json"):
    """the ground every building really covers (true metres): everything of the built meshes that comes lower than 4.2 m over the ground"""
    import shapely, contextlib

    if cache.exists() and cache.stat().st_mtime > max(
        f.stat().st_mtime for f in (*V2.glob("*.py"), V2 / "out/roads2d.json")
    ):
        return shapely.wkt.loads(json.loads(cache.read_text()))
    with contextlib.redirect_stdout(io.StringIO()):
        m = build(crowd=False)
    parts = []
    for key, q in m.d.items():
        if key.startswith(("bmembrane", "brim", "bsteel2", "cano_")):
            continue
        V, F = np.concatenate(q[0]), np.concatenate(q[3])
        G = O + V[:, :1] * E + V[:, 1:2] * L
        T = V[F]
        low = T[:, :, 2].min(1) - (FR.height(G[F].mean(1)) - BASE) < 4.2
        T = G[F][low]
        if not len(T):
            continue
        r = np.concatenate([T, T[:, :1]], 1)
        a = shapely.area(shapely.polygons(r)) > 1e-4
        parts += list(shapely.polygons(r[a])) + list(shapely.linestrings(r[~a][:, :3]))
    g = shapely.union_all(shapely.buffer(np.array(parts), 0.12, quad_segs=1, cap_style="square"))
    g = shapely.union_all([Polygon_(p.exterior) for p in shapely.get_parts(g)]).simplify(0.05)
    cache.write_text(json.dumps(g.wkt))
    return g


def main(out, td):
    m = build()
    w = W()
    tx = lambda b: w.texture(b, repeat=True)
    P_A = [
        [(228, 176, 48), (222, 120, 44), (198, 46, 38), (232, 190, 70)],
        [(226, 214, 188), (206, 204, 198), (230, 200, 110), (214, 210, 200), (222, 150, 70)],
        [(190, 40, 36), (140, 32, 40), (216, 100, 44), (176, 40, 40)],
    ]
    P_B = [(158, 74, 46), (164, 132, 58), (162, 92, 50), (78, 56, 98), (214, 70, 40)]
    # (beside the pole lap) a full stand reads dark, not orange: seats are seen in the shade between people, so they step back behind the crowd
    dim = lambda P, k, g: [tuple(int((v * (1 - g) + sum(c) / 3 * g) * k) for v in c) for c in P]
    P_A = [dim(p, 0.66, 0.30) for p in P_A]
    P_B = dim(P_B, 0.66, 0.30)
    img = lambda p, s=None: (lambda im: png(im.resize(s, Image.LANCZOS) if s else im))(Image.open(p).convert("RGB"))
    conc = tx(tex_concrete())
    # the game puts its animated spectators on materials called seat (crowds.ts); the stairs are "Steps" so nobody sits on them
    ST = {
        "a0": tex_seats(P_A[0], 11),
        "a1": tex_seats(P_A[1], 12),
        "a2": tex_seats(P_A[2], 13),
        "b": tex_seats(P_B, 12),
        "net": tex_seats([(48, 62, 56), (44, 57, 52), (52, 67, 60)], 19),
        "h": tex_seats(dim([(150, 66, 46), (166, 134, 62), (164, 150, 128), (132, 46, 42), (156, 92, 52)], 0.54, 0.45), 14),
    }
    ST = {k: tx(v) for k, v in ST.items()}
    PANS = {
        f"pan_{k}": w.material(f"Bld_Cushion_{k.upper()}", (0.94, 0.94, 0.94), 0.62, tex=v, alpha=0.4, double=True) for k, v in ST.items()
    }
    # alpha=0.4 on the high roofs: nothing is see-through, but the game's baked ground cover skips cut-out materials; it drew the roofs' cover as steps on their undersides
    import airbase

    foot_ = {
        "bfpostp": w.material("Bld_Foot_Fence_Pale", (0.265, 0.275, 0.240), 0.9, double=True),
        "bfpost": w.material("Bld_Foot_Fence", (0.105, 0.100, 0.088), 0.9, double=True),
        "bfmesh": w.material(
            "Mesh_Foot_Fence",
            (0.075, 0.076, 0.062),
            0.95,
            tex=tx((Path(__file__).resolve().parent / "parts/kit_tex/chainlink.png").read_bytes()),
            alpha="BLEND",
            double=True,
        ),
        "bbstep": w.material("Bld_Bank_Step", (0.52, 0.49, 0.42), 0.95, tex=conc),
    }  # the bank's steps: old concrete, not white
    M = {
        **foot_,
        **PANS,
        **airbase.materials(w, w, png, Image, ImageDraw),
        "bconc": w.material("Bld_Concrete", (0.92, 0.92, 0.90), 0.92, tex=conc),
        "bconcw": w.material("Bld_Concrete_Warm", (0.93, 0.85, 0.74), 0.94, tex=conc),
        "bconcj": w.material("Bld_Concrete_Joint", (0.42, 0.38, 0.32), 0.95, tex=conc),
        "bstepd": w.material("Bld_Stand_Dark_Step", (0.17, 0.185, 0.185), 0.9, tex=conc),
        "blip": w.material("Bld_Stand_Lip", (0.66, 0.68, 0.67), 0.85, tex=conc),
        "bbox": w.material(
            "Bld_Stand_Box", (0.85, 0.95, 0.92), 0.75, tex=tx(tex_panel((74, 88, 84), (58, 70, 67), 8, 4, seed=29, var=0.01))
        ),
        "bnetstep": w.material("Bld_Stand_Net_Step", (0.36, 0.41, 0.40), 0.9, tex=conc),
        "bendin": w.material("Bld_Stand_End_In", (0.50, 0.51, 0.50), 0.9, tex=conc),
        "bend": w.material("Bld_Stand_End", (0.20, 0.235, 0.235), 0.9, tex=conc),
        "bframe": w.material("Bld_Frame", (0.90, 0.90, 0.88), 0.9, tex=conc),
        "bstair": w.material("Bld_Steps", (0.95, 0.95, 0.93), 0.92, tex=conc, double=True),
        **{
            f"seat_a{i}": w.material(f"Bld_Seats_A{i}", (1, 1, 1), 0.62, tex=ST[f"a{i}"], alpha=0.4, double=True) for i, p in enumerate(P_A)
        },
        "bopen_rim": w.material("Bld_Opening_Rim", (0.55, 0.56, 0.57), 0.6, alpha=0.4),
        "seat_b": w.material("Bld_Seats_B", (1, 1, 1), 0.62, tex=ST["b"], alpha=0.4, double=True),
        "seat_bank": w.material("Bld_Seats_Bank", (1, 1, 1), 1.0, tex=tx(_clear()), alpha=0.4, double=True),
        "seat_p": w.material(
            "Bld_Seats_Pale",
            (1, 1, 1),
            0.75,
            tex=tx(tex_seats([(206, 202, 190), (196, 192, 182), (212, 208, 198)], 18)),
            alpha=0.4,
            double=True,
        ),
        "seat_net": w.material("Bld_Seats_Net", (1, 1, 1), 0.85, tex=ST["net"], alpha=0.4, double=True),
        "seat_h": w.material("Bld_Seats_H", (1, 1, 1), 0.62, tex=ST["h"], alpha=0.4, double=True),
        "bmembrane": w.material(
            "Bld_Membrane_Under", (0.86, 0.86, 0.84), 0.75, tex=tx(tex_panel((226, 226, 222), (176, 176, 174), 24, 2, seed=15, var=0.02))
        ),
        "bmembrane_top": w.material("Bld_Membrane", (0.93, 0.93, 0.92), 0.7, double=True),
        "brim": w.material("Bld_Umbrella_Rim", (0.74, 0.75, 0.76), 0.6),
        "bface": w.material("Bld_Front_White", (1, 1, 1), 0.85, tex=tx(tex_panel((226, 223, 214), (196, 192, 182), 4, 4, seed=19))),
        "bcolumn": w.material("Bld_Mast", (0.84, 0.85, 0.86), 0.45),
        "bsteel2": w.material("Bld_Stay", (0.75, 0.76, 0.78), 0.5, double=True),
        "broof2": w.material(
            "Bld_Pavilion_Roof", (1, 1, 1), 0.6, tex=tx(tex_panel((164, 167, 168), (120, 123, 125), 16, 1, seed=16, var=0.015)), metal=0.1
        ),
        "bwall": w.material("Bld_Wall", (0.95, 0.94, 0.90), 0.85, tex=tx(tex_panel((214, 211, 202), (180, 177, 168), 4, 4, seed=17))),
        "bsteel": w.material("Bld_Steel", (0.46, 0.48, 0.50), 0.5, metal=0.5, double=True),
        "bglass": w.material("Bld_Glazing", (1, 1, 1), 0.16, tex=tx(tex_curtain((52, 78, 86), (120, 128, 130), 4, 2, seed=3)), metal=0.0),
        "blouv": w.material("Bld_Tower_Louvre", (1, 1, 1), 0.55, tex=tx(tex_louvre((196, 208, 208), (112, 134, 138)))),
        "blouvd": w.material(
            "Bld_Tower_Front", (1, 1, 1), 0.35, tex=tx(tex_louvre((178, 194, 196), (94, 118, 122), seed=10, var=0.08, duty=0.50))
        ),
        "bplain": w.material("Bld_Plain_White", (0.78, 0.765, 0.735), 0.8),
        "bdrum": w.material("Bld_Control_Drum", (0.56, 0.62, 0.57), 0.7),
        "bdrumglass": w.material("Bld_Control_Glass", (1, 1, 1), 0.2, tex=tx(tex_curtain((74, 96, 90), (150, 162, 154), 4, 1, seed=8))),
        "bwalld": w.material("Bld_Pavilion_Wall", (0.20, 0.215, 0.23), 0.85, double=True),
        "bwallg": w.material("Bld_Pavilion_Wall_Pale", (0.46, 0.46, 0.445), 0.85, double=True),
        "btowerbase": w.material("Bld_Tower_Base", (0.018, 0.026, 0.028), 0.35),
        "btower": w.material(
            "Bld_Tower_Glass", (1, 1, 1), 0.14, tex=tx(tex_curtain((70, 112, 112), (150, 168, 168), 8, 14, seed=4)), metal=0.0
        ),
        "broof": w.material(
            "Bld_Roof",
            (0.92, 0.93, 0.95),
            0.6,
            tex=tx(tex_panel((200, 202, 206), (184, 186, 191), 16, 1, seed=5, var=0.008)),
            metal=0.1,
            alpha=0.4,
        ),
        "bwing": w.material(
            "Bld_Wing_Cladding", (1, 1, 1), 0.55, tex=tx(tex_panel((206, 206, 202), (168, 168, 166), 10, 8, seed=6)), metal=0.05, alpha=0.4
        ),
        "bwing_under": w.material(
            "Bld_Wing_Under", (1.0, 1.0, 1.0), 0.8, tex=tx(tex_panel((196, 198, 202), (150, 152, 156), 12, 3, seed=7)), alpha=0.4
        ),
        "bsoffit": w.material(
            "Bld_Soffit", (0.95, 0.95, 0.97), 0.85, tex=tx(tex_panel((190, 190, 192), (128, 128, 130), 24, 1, seed=8)), alpha=0.4
        ),
        "boval": w.material("Bld_Wing_Sign", (1, 1, 1), 0.7, tex=w.texture(tex_oval("wing")), alpha=0.4),
        "boval_rim": w.material("Bld_Wing_Sign_Rim", (0.30, 0.32, 0.33), 0.6, alpha=0.4),
        "bdark": w.material("Bld_Opening", (0.035, 0.045, 0.05), 0.3, alpha=0.4),
        "bgarage": w.material("Bld_Garage", (1, 1, 1), 0.8, tex=tx(tex_garage())),
        "bgarhead": w.material("Bld_Garage_Head", (1, 1, 1), 0.7, tex=tx(tex_garhead())),
        "bgarfloor": w.material("Bld_Garage_Floor", (0.42, 0.45, 0.46), 0.45),
        "bgarwall": w.material("Bld_Garage_Wall", (0.30, 0.32, 0.33), 0.8),
        "bpillar": w.material("Bld_Pillar", (0.62, 0.62, 0.60), 0.85, tex=conc),
        "bsoffit2": w.material("Bld_Pit_Soffit", (0.80, 0.80, 0.79), 0.7),
        "beave": w.material("Bld_Pit_Eave", (0.66, 0.67, 0.68), 0.55),
        "bband": w.material("Bld_Pit_Band", (1, 1, 1), 0.65, tex=tx(tex_band())),
        "bpitglass": w.material("Bld_Pit_Glass", (1, 1, 1), 0.06, tex=tx(tex_pitglass()), metal=0.0),
        "btvpit": w.material("Bld_Pit_Screen", (0.95, 0.95, 0.95), 0.6, tex=w.texture(tex_tvpit())),
        "btvlight": w.material("Bld_Video_Light", (0.62, 0.64, 0.68), 0.8),
        "brbed": w.material("Bld_Rail_Bed", (1, 1, 1), 1.0, tex=w.texture(DEP.tex_bed(png, Image), repeat=True)),
        "brw": w.material("Bld_Raceweek", (1, 1, 1), 0.55, tex=w.texture(RW.tex_palette(png, Image)), double=True),
        "btvrace": w.material("Bld_Video_Race", (0.95, 0.95, 0.95), 0.6, tex=w.texture(RW.tex_race(png, Image, ImageDraw))),
        "blakeglass": w.material(
            "Bld_Lake_Glazing", (1, 1, 1), 0.08, tex=tx(tex_curtain((92, 134, 142), (150, 158, 160), 4, 2, seed=5)), metal=0.25
        ),
        "bpad": w.material(
            "Bld_Paddock_Print", (0.92, 0.92, 0.92), 0.6, tex=w.texture(png(Image.open(V2 / "parts/paddock_sheet.jpg").convert("RGB")))
        ),
        "btvpic": w.material("Bld_Video_Picture", (0.9, 0.9, 0.9), 0.8, tex=w.texture(tex_tvpic())),
        "btentblue": w.material("Bld_Tent_Blue", (0.055, 0.20, 0.42), 0.8),
        "byellow": w.material("Bld_Pit_Yellow", (0.86, 0.60, 0.07), 0.6),
        "bpanel": w.material("Bld_Panel", (0.70, 0.71, 0.72), 0.6),
        "bfront": w.material(
            "Bld_Stand_Front", (0.95, 0.97, 0.95), 0.9, tex=tx(tex_panel((176, 169, 153), (124, 118, 106), 1, 1, seed=23, var=0.0))
        ),
        "bbase": w.material("Bld_Base_Dark", (0.075, 0.085, 0.078), 0.8, tex=conc),
        "bcabin": w.material("Bld_Cabin", (0.03, 0.09, 0.07), 0.75),
        "btruss": w.material("Bld_Truss", (0.13, 0.14, 0.17), 0.6, metal=0.3, alpha=0.4),
        "bunit": w.material("Bld_Unit", (0.050, 0.072, 0.066), 0.55),
        "bunitroof": w.material("Bld_Unit_Roof", (0.15, 0.19, 0.18), 0.6),
        "btframe": w.material("Bld_Timing_Frame", (0.17, 0.185, 0.20), 0.55, metal=0.2),
        "bgsign": w.material("Bld_Green_Sign", (0.0044, 0.376, 0.209), 0.6),
        "bgsignart": w.material(
            "Bld_Green_Sign_Face",
            (1, 1, 1),
            0.6,
            tex=w.texture(png(Image.open(BRAND / "lc_theme_goldeng.png").convert("RGB").resize((768, 256), 3))),
        ),
        "bnavy": w.material("Bld_Navy_Sign", (0.022, 0.035, 0.12), 0.55),
        "bnavylogo": w.material(
            "Bld_Navy_Logo", (1, 1, 1), 0.55, tex=w.texture(png(Image.open(BRAND / "lc_lockup_bandnavy.png").convert("RGB")))
        ),
        "bbanner": w.material("Bld_Stand_Banner", (1, 1, 1), 0.75, tex=w.texture(MST.tex_plum(BRAND))),
        "bscreen": w.material("Bld_Screen_Back", (0.03, 0.045, 0.045), 0.7),
        "btiming": w.material("Bld_Timing", (1, 1, 1), 0.6, tex=w.texture(tex_timing())),
        "blogo": w.material("Bld_Timing_Head", (1, 1, 1), 0.6, tex=w.texture(png(Image.open(BRAND / "lc_name_carbon.png").convert("RGB")))),
        "bterrace": w.material(
            "Bld_Terrace", (1, 1, 1), 0.9, tex=tx(tex_panel((200, 192, 176), (150, 116, 98), 2, 2, W_=128, H=128, seed=10))
        ),
        "bred": w.material("Bld_Red", (0.62, 0.07, 0.06), 0.75, tex=tx(tex_panel((225, 225, 225), (170, 170, 170), 3, 3, seed=13))),
    }
    for k, c in enumerate(((0.80, 0.24, 0.05), (0.62, 0.05, 0.05), (0.86, 0.56, 0.08))):
        M[f"disc{k}"] = w.material(f"Bld_Disc_{k}", c, 0.6, alpha=0.4)
    M |= HS.materials(w, tx, conc, png, Image, ImageDraw)
    M |= TSD.materials(w, tx, png, Image, ImageDraw)
    M |= T12B.materials(w, tx, png)
    M |= W16.materials(w, tx)
    M |= GDN.materials(w, tx, png, Image)
    M |= UP.materials(w, tx, conc, png, Image, ImageDraw)
    M |= MST.materials(w, tx, conc, BRAND)
    M |= T1S.materials(w, tx, conc, BRAND, MST.png_, MST._noise, MST.art)
    M |= HP.materials(w, tx, conc, BRAND, MST.png_, MST._noise, MST.art)
    off = np.array(json.loads(Path(td).read_text())["metadata"]["modelOffset"])
    base = BASE
    tris = 0
    for key in sorted(k_ for k_ in m.d if not k_.startswith("cano_")):
        V, N, UV, F = (np.concatenate(q) for q in m.d[key][:4])
        G = O + V[:, :1] * E + V[:, 1:2] * L
        Ng = N[:, :1] * E + N[:, 1:2] * L
        w.tri_mesh(
            f"Prop_{key}",
            np.c_[G[:, 0], V[:, 2] + base, -G[:, 1]] + off,
            F,
            UV,
            M[key],
            N=np.c_[Ng[:, 0], N[:, 2], -Ng[:, 1]],
            COL=UP.colours(m, key),
        )
        tris += len(F)
    w.write(out)
    print(f"buildings: {tris} triangles, {len(m.d)} materials, base {base:.2f} m, {Path(out).stat().st_size / 1e6:.1f} MB -> {out}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
