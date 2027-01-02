"""Barrier-kit textures, made once and shared by the Blender look-dev (kit_blender.py) and the game build, so what is
judged is what is driven past. CC0 grain (ambientCG) + what weather and use do to each surface, drawn here.

    python3 scripts/shanghai/v2/kit_tex.py            -> scripts/shanghai/v2/parts/kit_tex/*.png

Walls are one texture per wall height: u = 4 m along the wall (tiles), v = the full height (does not tile: row 0 is the
top of the wall, so grime sits at the foot and streaks hang from the top).
"""

import os
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

V2 = Path(__file__).resolve().parent
OUT = V2 / "parts/kit_tex"
OUT.mkdir(parents=True, exist_ok=True)
SRC = Path(os.environ.get("SHANGHAI_SCANS", V2 / "out/scans")) / "ambientcg"  # the CC0 downloads, one folder each
RNG = np.random.default_rng(23)
PX_M = 256  # pixels per metre on walls


def _grain(name, size):
    c = Image.open(next((SRC / name).glob("*_Color.jpg"))).convert("L").resize((size, size), Image.LANCZOS)
    a = np.asarray(c, float)
    low = np.asarray(c.filter(ImageFilter.GaussianBlur(size / 20)), float)
    return a - low


def _noise(h, w, cell, rng=RNG):
    small = rng.normal(0, 1, (max(2, h // cell + 2), max(2, w // cell + 2)))
    return (
        np.asarray(Image.fromarray(((small - small.min()) / np.ptp(small) * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC), float)
        / 255
        - 0.5
    )


def wall(height, name, tall=False, grey=176):
    W, H = 4 * PX_M, int(round(height * PX_M))
    g = _grain("Concrete034", 1024)
    gr = np.tile(g, (H // 1024 + 1, W // 1024 + 1))[:H, :W]
    v = grey + gr * 0.85 + _noise(H, W, 96) * 10  # grain + broad mottling (subtle)
    z = (H - 1 - np.arange(H))[:, None] / PX_M  # metres above the foot (row 0 = top)
    splash = np.clip(_noise(H, W, 6) * 2.2 + 0.5, 0, 1)
    v *= 1 - (0.30 * np.exp(-z / 0.10) + 0.10 * np.exp(-z / 0.40)) * (0.75 + 0.5 * splash)  # grime: spray, tyre dust
    top = np.arange(H)[:, None] / PX_M  # metres below the top
    cols = np.clip(_noise(1, W, 24)[0] + 0.5, 0, 1) ** 3  # where the run-off concentrates
    v *= 1 - 0.10 * cols[None, :] * np.exp(-top / (0.6 if not tall else 1.4))  # rain streaks from the top edge
    if tall:
        for lift in np.arange(1.2, height, 1.2):  # formwork lift lines
            r = int((height - lift) * PX_M)
            v[max(0, r - 1) : r + 2] *= 0.92
        for zz in np.arange(0.3, height - 0.1, 0.6):  # tie holes, 0.6 m grid, 25 mm, filled
            for xx in np.arange(0.3, 4.0, 0.6):
                r, c = int((height - zz) * PX_M), int(xx * PX_M)
                yy, xx2 = np.ogrid[-4:5, -4:5]
                m = yy**2 + xx2**2 <= 16
                sl = v[r - 4 : r + 5, c - 4 : c + 5]
                if sl.shape == m.shape:
                    sl[m] *= 0.86
    col = np.dstack([v, v * 0.995, v * 0.975])
    Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).save(OUT / f"{name}.png", optimize=True)
    # normal from the grain (tangent space, OpenGL), roughness: concrete ~0.85, the grime a little shinier
    hgt = np.asarray(Image.fromarray(np.clip(gr + 128, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0)), float)
    dx = np.gradient(hgt, axis=1) * 0.06
    dy = np.gradient(hgt, axis=0) * 0.06
    nz = np.ones_like(dx)
    n = np.dstack([-dx, dy, nz])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)).save(OUT / f"{name}_normal.png", optimize=True)


def chainlink():
    """diamond chain-link, drawn: wires at +-45 deg, 50 mm opening, crisp alpha, thin and dark: see-through as on the onboard; 1 m tile"""
    size, wire_mm = 1024, 2.6
    step = 0.05 * size * np.sqrt(2)
    w = max(1.2, wire_mm / 1000 * size * 1.6)
    yy, xx = np.mgrid[0:size, 0:size].astype(float)

    def stripes(c):
        v = c % step
        return np.minimum(v, step - v)

    a = np.minimum(stripes(xx + yy), stripes(xx - yy))
    alpha = np.clip(1.0 - (a - w / 2) / 1.0, 0, 1)
    shade = 0.75 + 0.25 * np.cos((xx + yy) / step * np.pi * 2) * 0.5
    col = np.dstack([np.full((size, size), c, float) * shade for c in (20, 22, 24)]) + np.random.default_rng(7).normal(
        0, 4, (size, size, 1)
    )
    Image.fromarray(np.dstack([np.clip(col, 0, 255), alpha * 255]).astype(np.uint8), "RGBA").save(OUT / "chainlink.png")


def grime(name="grime", W=2048, H=256):
    """the dirt and tyre rubber at the foot of the boards: u = 8 m along (tiles), v = 0.6 m up (row 0 = top);
    alpha only where there is dirt (a strip laid in front of the boards): a soft band at the foot, uneven streaks rising
    from it, a few black rubber smears where cars touched, splash spots"""
    v = np.linspace(1, 0, H)[:, None]  # 1 at the top ... 0 at the foot
    band = np.clip(1 - v / 0.30, 0, 1) ** 1.5 * (0.55 + 0.45 * np.clip(_noise(H, W, 64) * 2.5 + 0.5, 0, 1))
    st = np.clip(_noise(1, W, 6)[0] * 3.0 + 0.2, 0, 1)[None, :]  # streaks: narrow columns of dirt
    streak = st * np.clip(1 - v / (0.35 + 0.5 * np.clip(_noise(1, W, 40)[0] + 0.5, 0, 1))[None, :], 0, 1) ** 2 * 0.55
    a = np.clip(band * 0.42 + streak * 0.5, 0, 1)  # race week: nearly clean boards (ph_005)
    for _ in range(9):  # rubber smears (black, glossy-ish)
        x0 = RNG.integers(0, W - 400)
        L = RNG.integers(120, 420)
        y0 = RNG.uniform(0.45, 0.85) * H
        th = RNG.uniform(8, 26)
        xx = np.arange(W)[None, :]
        yy = np.arange(H)[:, None]
        yc = y0 + (xx - x0) * RNG.uniform(-0.08, 0.08)
        m = np.exp(-(((yy - yc) / th) ** 2)) * ((xx >= x0) & (xx < x0 + L)) * np.clip(np.sin(np.pi * (xx - x0) / L), 0, 1)
        a = np.maximum(a, m * RNG.uniform(0.2, 0.4))
    spots = (RNG.random((H, W)) > 0.9985) * (v < 0.45)
    a = np.maximum(
        a, np.asarray(Image.fromarray((spots * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2)), float) / 255 * 1.6 * 0.5
    )
    col = np.dstack([np.full((H, W), 34.0), np.full((H, W), 31.0), np.full((H, W), 28.0)]) * (1 + _noise(H, W, 32)[..., None] * 0.4)
    Image.fromarray(np.dstack([np.clip(col, 0, 255), np.clip(a, 0, 1) * 255]).astype(np.uint8), "RGBA").save(
        OUT / f"{name}.png", optimize=True
    )


def tecpro_plastic(rgb, name, size=512):
    """rotomoulded polyethylene: slightly mottled, satin, scuffed low down and on the track face"""
    a = np.dstack([np.full((size, size), c, float) for c in rgb])
    n = _noise(size, size, 48)[..., None]
    a *= 1 + n * 0.05 + RNG.normal(0, 0.012, (size, size, 1))
    yy = np.linspace(0, 1, size)[:, None, None]
    scuff = np.clip(_noise(size, size, 8) + 0.2, 0, 1)[..., None]
    a *= 1 - 0.20 * np.clip((yy - 0.82) / 0.18, 0, 1) * scuff  # tyre black low on the face
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(OUT / f"{name}.png", optimize=True)


def sleeve(colour, length_m, height_m, name):
    """a printed TecPro sleeve: the brand-kit wordmark repeated along its length (one every ~5 m), sized to the sleeve"""
    import sys

    sys.path.insert(0, str(V2))
    import brand_kit as BK

    W, H = int(length_m * 200), int(height_m * 200)
    n = max(1, round(length_m / 5.0))
    h = H * 0.42  # 200 px/m: crisp at arm length; h = H * 0.42
    _, w = BK.wordmark(0, 0, h)
    body = ""
    for k in range(n):
        cx = W * (k + 0.5) / n
        g, _ = BK.wordmark(cx - w / 2, (H - h * BK.WM_DEEP) / 2, h, BK.way_for(colour))
        body += g
    BK.render([(str(OUT / f"{name}.png"), BK.svg(W, H, BK.PALETTE[colour], body))])


def tyre(name="tyre", W=1024, H=256):
    """tyre surface, u = round the tyre (4 repeats), v = across the profile (0 = inner bead ... 1 = back to the bead):
    tread band in the middle third with 3 circumferential grooves + lateral sipes, sidewalls a touch lighter with a
    moulded ring of lettering-like ribs; colour + normal"""
    v = np.full((H, W), 30.0)
    hgt = np.zeros((H, W))
    yy, xx = np.mgrid[0:H, 0:W].astype(float)
    yy /= H
    xx /= W  # full grids (masks index the image)
    tread = (yy > 0.40) & (yy < 0.60)
    for g in (0.445, 0.5, 0.555):
        hgt -= np.exp(-(((yy - g) / 0.006) ** 2)) * tread  # circumferential grooves
    sipe = (np.abs(((xx * 4 * 60) % 1) - 0.5) < 0.08) & tread & ~(np.abs(yy - 0.5) < 0.02)
    hgt -= sipe * 0.6
    side = (yy < 0.38) | (yy > 0.62)
    v[side] += 6
    for ring in (0.22, 0.78):  # moulded rib ring on each sidewall
        rib = (np.abs(yy - ring) < 0.02) & ((xx * 4 * 24) % 1 < 0.6)
        hgt += rib * 0.4
        v[rib] += 5
    v += _noise(H, W, 16) * 6
    v[tread] -= 4
    Image.fromarray(np.clip(np.dstack([v, v, v * 1.02]), 0, 255).astype(np.uint8)).save(OUT / f"{name}.png", optimize=True)
    h2 = np.asarray(
        Image.fromarray(((hgt - hgt.min()) / (np.ptp(hgt) + 1e-9) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2)), float
    )
    dx = np.gradient(h2, axis=1) * 0.05
    dy = np.gradient(h2, axis=0) * 0.05
    n = np.dstack([-dx, dy, np.ones_like(dx)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)).save(OUT / f"{name}_normal.png", optimize=True)


def tyre_top(name="tyre_top", PX=256):
    """a tyre wall seen from above: 3 x 3 used tyres (0.62 m) in each 1.86 m x 1.92 m tile
    (u along the wall, v across it, row 0 = the face side), the rows bolted tight; rims empty (dark wells), the gaps
    between the tyres in shadow; sidewalls worn black-grey with a lighter dust ring and scuffs"""
    W, H = int(1.86 * PX), int(1.92 * PX)
    yy, xx = np.mgrid[0:H, 0:W].astype(float) / PX
    v = np.full((H, W), 14.0) + _noise(H, W, 8) * 4  # gaps: deep shadow
    for i in range(3):
        for j in range(3):
            cx, cy = 0.31 + 0.62 * i, 0.32 + 0.64 * j
            r = np.hypot(xx - cx, yy - cy)
            ring = (r < 0.31) & (r > 0.19)
            well = r <= 0.19
            sh = 38 + 10 * np.cos(np.arctan2(yy - cy, xx - cx) - 0.8) * ring  # rounded sidewall, lit from one side
            v[ring] = (sh + _noise(H, W, 6) * 5)[ring]
            v[ring & (np.abs(r - 0.29) < 0.012)] += 10  # dust ring at the shoulder
            v[well] = 9 + 14 * np.clip((r[well] - 0.10) / 0.09, 0, 1)  # the rim well, dark at the bottom
    Image.fromarray(np.clip(np.dstack([v, v, v * 1.02]), 0, 255).astype(np.uint8)).save(OUT / f"{name}.png", optimize=True)


def tyre_stack(name="tyre_stack", PX=320):
    """the back of a tyre wall: stacks of used road tyres 5 high (0.24 m each over 1.2 m), 3 stacks per 1.89 m tile (u along, v down
    from the top): round stacks with deep shadow between them, tread blocks that close up towards the sides, two grooves,
    rounded shoulders, every tyre a little different in tone and seat, dust on the shoulders"""
    dust = np.clip(_noise(int(1.2 * 256), int(1.89 * 256), 10) * 2.2 + 0.5, 0, 1)
    R = np.random.default_rng(24)
    W, H = int(1.89 * PX), int(1.2 * PX)
    yy, xx = np.mgrid[0:H, 0:W].astype(float) / PX
    dust = np.asarray(Image.fromarray((dust * 255).astype(np.uint8)).resize((W, H)), float) / 255
    v = np.full((H, W), 5.0)
    warm = np.zeros((H, W))
    for j in range(5):
        for i in range(3):
            x = (xx - 0.63 * (i + 0.5) - R.uniform(-0.012, 0.012)) / R.uniform(0.298, 0.308)
            f = (yy - 0.24 * j) / 0.24
            on = (np.abs(x) < 1) & (f >= 0) & (f < 1)
            c = np.sqrt(np.clip(1 - x**2, 0, 1))
            th = np.arcsin(np.clip(x, -1, 1)) + R.uniform(0, 0.2)
            e = np.abs(f - 0.5) * 2  # e: 0 = middle of the tread, 1 = where two tyres touch
            face = np.clip((0.97 - e + 0.10 * c) / 0.30, 0, 1) ** 0.7
            tread = e < 0.66
            q = R.uniform(0.80, 1.25)
            b = (30 + 26 * c) * face * q
            slot = np.abs(((th + 0.10 * np.sign(f - 0.5) * (f - 0.5) * 2) / 0.17) % 1 - 0.5) > 0.40
            b = np.where(tread & slot & (e > 0.20), b * 0.42, b)  # cross grooves of the outer blocks
            b = np.where(np.abs(e - 0.20) < 0.045, b * 0.38, b)
            b = np.where(np.abs(e - 0.70) < 0.03, b * 0.7, b)  # the two long grooves, the edge of the tread
            s = np.clip((e - 0.66) / 0.2, 0, 1) * (f < 0.5) * face * c
            b = b + 26 * s * dust
            v = np.where(on, b, v)
            warm = np.where(on, s * dust, warm)
    v = v * (0.92 + 0.16 * dust)
    foot = np.clip((yy - 1.0) / 0.2, 0, 1) * dust * (v > 8)
    v = v + foot * 14
    warm = np.clip(warm + foot, 0, 1)
    Image.fromarray(
        np.clip(np.dstack([v * (1 + 0.10 * warm), v * (1 + 0.03 * warm), v * (1.02 - 0.12 * warm)]), 0, 255).astype(np.uint8)
    ).save(OUT / f"{name}.png", optimize=True)


def belt(name="belt", W=1024, H=1024, rgb=(22, 22, 24)):
    """conveyor-belt face (1.2 m wide x 1.05 m, u along, v up: row 0 = the top): black rubber, scuffs and arcs of tyre
    rubber low down (cars brush it), dust at the foot, the fabric weave faintly"""
    g = _grain("Rubber004", 1024)[:H, :W]
    v = np.full((H, W), float(rgb[0])) + g * 0.35 + _noise(H, W, 64) * 6
    yy = np.arange(H)[:, None] / H
    v *= 1 + 0.35 * np.clip((yy - 0.8) / 0.2, 0, 1) * (0.6 + _noise(H, W, 10))  # grey dust at the foot (lighter)
    for _ in range(14):  # tyre scuffs: dark glossy arcs low down
        cx, cy, r = RNG.uniform(0, W), RNG.uniform(0.55, 0.95) * H, RNG.uniform(60, 220)
        y2, x2 = np.ogrid[:H, :W]
        d = np.abs(np.hypot(x2 - cx, (y2 - cy) * 3) - r)
        v -= 6 * np.exp(-((d / 6) ** 2))
    weave = ((np.arange(W)[None, :] % 6) < 1) * 1.5
    v += weave
    col = np.dstack([v, v, v * 1.03])
    Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).save(OUT / f"{name}.png", optimize=True)


def gantry_banner(colour, length_m, height_m, name, kind="lockup"):
    """overhead gantry fabric: brand-kit lockups repeated along the beam (one every ~8 m), 100 px/m"""
    import sys

    sys.path.insert(0, str(V2))
    import brand_kit as BK

    W, H = int(length_m * 100), int(height_m * 100)
    n = max(1, round(length_m / 8.0))
    body = ""
    k_ = min(H * 0.62 / 128.0, (W / n) * 0.8 / 895.0)
    for k in range(n):
        x0 = W * (k + 0.5) / n - 895 * k_ / 2
        y0 = (H - 122 * k_) / 2
        wm, _ = BK.wordmark(0, 0, (BK.WM_BOX[3] - BK.WM_BOX[1]), BK.way_for(colour), tagline=True)
        wm = wm.replace(f'<g transform="translate({-BK.WM_BOX[0]:.2f} {-BK.WM_BOX[1]:.2f}) scale(1.00000)">', "<g>", 1)
        body += f'<g transform="translate({x0:.1f} {y0:.1f}) scale({k_:.5f})">{BK.BADGE}{wm}</g>'
    BK.render([(str(OUT / f"{name}.png"), BK.svg(W, H, BK.PALETTE[colour], body))])


def brake_board(number, name, W=1120, H=640, bg="#F2F3F0", ink="#0B0C10"):
    """braking-distance board (default white face, the number in bold black; 2026 T1 150 / 100 are blue with white) (Geist Bold, LibreCorsa's text face, as outlines),
    a thin dark border; 800 px/m"""
    import sys

    sys.path.insert(0, str(V2))
    import brand_kit as BK

    body = ""  # no border: the real ones are plain foam blocks (pf_056, ph_047)
    if number != "":
        f = BK._font(BK.FONTS / "geist-variable.woff2", 700)
        size = H * 0.78
        d, w = BK.text_path(f, str(number), size, 0.02)
        k = min(1.0, W * 0.84 / w)
        x0 = (W - w * k) / 2
        base = H / 2 + size * 0.36 * k
        body = f'<path transform="translate({x0:.1f} {base:.1f}) scale({k:.4f})" d="{d}" fill="{ink}"/>'
    BK.render([(str(OUT / f"{name}.png"), BK.svg(W, H, bg, body))])


def limit_sign(number, name, W=720, H=1000):
    """a speed-limit board: the plain road sign (red ring, black number) on a white panel"""
    import sys

    sys.path.insert(0, str(V2))
    import brand_kit as BK

    f = BK._font(BK.FONTS / "geist-variable.woff2", 700)
    size = 300
    d, w = BK.text_path(f, str(number), size, 0.0)
    y = H * 0.40
    body = f'<circle cx="{W / 2}" cy="{y}" r="255" fill="none" stroke="#C8161D" stroke-width="66"/><path transform="translate({(W - w) / 2:.1f} {y + size * 0.36:.1f})" d="{d}" fill="#0B0C10"/>'
    BK.render([(str(OUT / f"{name}.png"), BK.svg(W, H, "#F2F3F0", body))])


def gantry_leg(colour, width_m, height_m, name):
    """a gantry leg's fabric: the badge near the top, the circuit's Chinese name running down (one character per row)"""
    import sys

    sys.path.insert(0, str(V2))
    import brand_kit as BK

    W, H = int(width_m * 120), int(height_m * 120)
    ink = "#08090D" if colour in BK.LIGHT else "#F5F7FA"
    bh = W * 0.7
    body = f'<g transform="translate({(W - bh) / 2:.1f} {W * 0.25:.1f}) scale({bh / 128:.4f})">{BK.BADGE}</g>'
    z = BK.zh_outline()
    n = len(BK.NAME_ZH)
    cell = (H - W * 1.3) / (n + 1)
    sz = min(W * 0.62, cell * 0.8)
    for i, ch in enumerate(BK.NAME_ZH):
        d, w = BK.text_path(BK._font(BK.ZH_FONT, 700), ch, sz) if BK.ZH_FONT.exists() else ("", sz)
        body += f'<path transform="translate({(W - w) / 2:.1f} {W * 1.3 + cell * (i + 1):.1f})" d="{d}" fill="{ink}"/>'
    BK.render([(str(OUT / f"{name}.png"), BK.svg(W, H, BK.PALETTE[colour], body))])


if __name__ == "__main__":
    gantry_leg("navy", 0.8, 7.4, "gantry_leg_navy")
    gantry_banner("navy", 24.0, 1.8, "gantry_banner_navy")
    gantry_banner("navy", 15.2, 1.8, "gantry_banner_navy14")
    for n_ in (50, 100, 150, 200):
        brake_board(n_, f"brake_{n_}")
    limit_sign(80, "brake_limit80")
    brake_board("", "brake_blank")
    brake_board("SM", "brake_sm")
    brake_board("OT", "brake_ot")
    for n_ in (100, 150):
        brake_board(n_, f"brake_{n_}_blue", bg="#2A7CC8", ink="#F5F7FA")  # 2026 T1 (pd_002-005)
    tyre()
    belt()
    tyre_top()
    tyre_stack()
    sleeve("yellow", 7.2, 0.96, "sleeve_yellow")
    wall(1.25, "wall_low")
    grime()
    wall(2.8, "wall_tall", tall=True)
    chainlink()
    tecpro_plastic((246, 134, 20), "tecpro_orange")
    tecpro_plastic((244, 178, 16), "tecpro_amber")
    tecpro_plastic((200, 24, 30), "tecpro_red")
    tecpro_plastic((150, 152, 154), "tecpro_grey")
    print("kit textures ->", OUT)
