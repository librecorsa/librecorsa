"""Ground textures: one tile per surface, from Poly Haven CC0 scans (2K, real-world sizes known).

  grass     withered_grass (straw) with leafy_grass patches      2 m scans -> 4 m tile
  gravel    gravel_floor, regraded to the light tan of the traps  2.25 m    -> 4.5 m tile
  runoff    asphalt_04 (light grey, worn)                         4.04 m    -> 4.04 m tile
  pit       asphalt_pit_lane                                      2 m       -> 4 m tile
  concrete  concrete_floor_01                                     2 m       -> 4 m tile
  track     asphalt_track (colour only: the game adds its own rubber line and aggregate bump)  2 m -> 4 m tile
Each tile is 2048 px (colour, normal) and 1024 px (ORM = glTF occlusion / roughness / metal), ~2 mm a texel.
Large-scale variation (dry / green patches, wear) is NOT in the tile: build3d writes it per vertex (COLOR_0) from
world-space noise, so nothing repeats at distance. Colours: the race-week track tour (sun, 2026), see TARGET.
Writes parts/ground/ground_<name>_{color,normal,orm}.webp and prints each tile's metres (GROUND_TILE in build3d).
Usage: python ground_tex.py [--src out/scans/polyhaven]
"""

import argparse, json, os
from pathlib import Path
import numpy as np
from PIL import Image

V2 = Path(__file__).resolve().parent
OUT = V2 / "parts/ground"
ap = argparse.ArgumentParser()
ap.add_argument("--src", default=str(Path(os.environ.get("SHANGHAI_SCANS", V2 / "out/scans")) / "polyhaven"))
SRC = Path(ap.parse_args().src)
USED = {
    ("track", "color"): 1792,
    ("runoff", "color"): 1536,
    ("runoff", "normal"): 1536,
    ("track", "normal"): 1280,
    ("gravel", "color"): 1152,
    ("grass", "color"): 1280,
    ("gravel", "normal"): 768,
    ("lawn", "color"): 768,
    ("lawn", "normal"): 512,
    ("paving", "normal"): 768,
    ("paving", "color"): 896,
}
CS, DS = 2048, 1024  # colour / normal size, ORM size


def load(k, m, mode="RGB"):
    return np.asarray(Image.open(SRC / k / f"{k}_{m}_2k.jpg").convert(mode), dtype=np.float32) / 255.0


def tiled(img, n, size):
    t = np.tile(img, (n, n, 1))
    return (
        np.asarray(Image.fromarray((np.clip(t, 0, 1) * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS), dtype=np.float32) / 255.0
    )


def noise(seed, cells, size=CS):
    """tileable smooth noise 0..1 with features ~size/cells (periodic spectrum: wraps at the tile edge)"""
    rng = np.random.default_rng(seed)
    k = np.fft.fftfreq(size) * size
    KX, KY = np.meshgrid(k, k)
    R = np.hypot(KX, KY)
    spec = np.exp(-(((R - cells) / (0.6 * cells)) ** 2)) * (R > 0) * np.exp(2j * np.pi * rng.random((size, size)))
    n = np.real(np.fft.ifft2(spec))
    n = (n - n.mean()) / (n.std() + 1e-9)
    return 1 / (1 + np.exp(-1.8 * n))


def flatten(img, tile_m, keep_m=0.6):
    """periodic high-pass: removes the tile's variation larger than ~keep_m (blotches that would repeat every tile),
    keeping grain, blades and stones; the large patches come from the vertex colours instead"""
    size = img.shape[0]
    k = np.fft.fftfreq(size) * size
    KX, KY = np.meshgrid(k, k)
    R = np.hypot(KX, KY)
    cut = tile_m / keep_m  # cycles per tile below which variation goes
    hp = 1 - np.exp(-((R / cut) ** 2) * 2)
    hp[0, 0] = 1  # keep the mean (R = 0)
    out = np.stack([np.real(np.fft.ifft2(np.fft.fft2(img[..., c]) * hp)) for c in range(img.shape[2])], -1)
    return np.clip(out, 0, 1)


def flat_normal(n, k):
    """a normal map's bumps x k (paint fills the surface)"""
    v = n * 2 - 1
    v[..., :2] *= k
    v /= np.linalg.norm(v, axis=2, keepdims=True)
    return v * 0.5 + 0.5


def regrade(img, target, keep=1.0):
    t = np.array(target, np.float32) / 255.0
    m = img.reshape(-1, 3).mean(0)
    return np.clip(t + (img - m) * keep, 0, 1)


# (into a low sun in the game renderer) dry ground reads matte: a scan's roughness map keeps its
# texture variation but is lifted to a floor per surface (gravel and concrete scans came at ~0.5 and mirrored the sky)
ROUGH_FLOOR = {"grass": 0.92, "lawn": 0.92, "gravel": 0.88, "pit": 0.84, "concrete": 0.86}


def bomb(src, src_m, out_m, cell_m, seed, size=CS):
    """a larger tile with no internal repeat, from a small periodic scan: two offset grids of
    ~cell_m cells, each cell a randomly turned (90 deg steps) and shifted copy of the scan, blended softly with the
    contrast kept (variance-preserving). The result is periodic over out_m. src = {name: (S,S,C) array}; normal maps
    (name 'nor') get their XY turned with the copy."""
    from scipy.ndimage import map_coordinates

    S = int(round(size * src_m / out_m))  # the scan at the output's texel size
    src = {
        k: np.asarray(Image.fromarray((np.clip(v, 0, 1) * 255).astype(np.uint8)).resize((S, S), Image.LANCZOS), np.float32) / 255
        for k, v in src.items()
    }
    n = max(2, int(round(out_m / cell_m)))
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    out = {k: np.zeros((size, size, v.shape[2]), np.float32) for k, v in src.items()}
    wsum2 = np.zeros((size, size), np.float32)
    acc = {k: np.zeros_like(out[k]) for k in out}
    mean = {k: v.reshape(-1, v.shape[2]).mean(0) for k, v in src.items()}
    for g, off in enumerate((0.0, 0.5)):
        rot = rng.integers(0, 4, (n, n))
        sh = rng.random((n, n, 2)) * S
        fx, fy = xx * n / size + off, yy * n / size + off
        cx, cy = np.floor(fx).astype(int) % n, np.floor(fy).astype(int) % n
        w = (np.sin(np.pi * (fx % 1)) * np.sin(np.pi * (fy % 1))) ** 2 + 1e-4
        k_ = rot[cy, cx]
        ox, oy = sh[cy, cx, 0], sh[cy, cx, 1]
        u = np.where(k_ == 0, xx, np.where(k_ == 1, -yy, np.where(k_ == 2, -xx, yy))) + ox
        v = np.where(k_ == 0, yy, np.where(k_ == 1, xx, np.where(k_ == 2, -yy, -xx))) + oy
        for k, img in src.items():
            smp = np.stack([map_coordinates(img[..., c], [v % S, u % S], order=1, mode="grid-wrap") for c in range(img.shape[2])], -1)
            d = smp - mean[k]
            if k == "nor":  # turn the normal's XY with the copy (OpenGL: +Y up the image)
                nx, ny = d[..., 0].copy(), d[..., 1].copy()
                d[..., 0] = np.where(k_ == 0, nx, np.where(k_ == 1, ny, np.where(k_ == 2, -nx, -ny)))
                d[..., 1] = np.where(k_ == 0, ny, np.where(k_ == 1, -nx, np.where(k_ == 2, -ny, nx)))
            acc[k] += d * w[..., None]
        wsum2 += w * w
        if g == 0:
            wsum = w.copy()
        else:
            wsum += w
    for k in acc:
        o = mean[k] + acc[k] / np.sqrt(wsum2)[..., None]
        if k == "nor":
            v3 = o * 2 - 1
            v3 /= np.linalg.norm(v3, axis=2, keepdims=True)
            o = v3 * 0.5 + 0.5
        out[k] = np.clip(o, 0, 1)
    return out


import weather as WE

WEATHERED = ("grass", "lawn", "runoff", "concrete")
TILES = os.environ.get("TILES", "").split()  # only these are written (all when empty)


def save(name, color, normal, orm, tile_m, alpha=None):
    if TILES and name not in TILES:
        return tile_m
    OUT.mkdir(parents=True, exist_ok=True)
    if name in WEATHERED:
        color = WE.tile(
            color, name, tile_m
        )  # the soft unevenness of real ground, 0.4-4 m wide (weather.py); the larger patches are in the vertex colours
    if orm is not None and name in ROUGH_FLOOR:
        r = orm[..., 1]
        f = ROUGH_FLOOR[name]
        orm = orm.copy()
        orm[..., 1] = f + (1 - f) * (r - r.min()) / (r.max() - r.min() + 1e-6)

    def w(a, suf, size, over=None):
        im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
        if im.size[0] != size:
            im = im.resize((size, size), Image.LANCZOS)
        px = USED.get((name, suf), 512 if suf == "orm" else 1024)  # the size the game gets
        if im.width > px:
            im = im.resize((px, px), Image.LANCZOS)
        if over is not None:
            im.putalpha(Image.fromarray((over * 255).round().astype(np.uint8)))
        im.save(
            OUT / f"ground_{name}_{suf}.webp",
            quality={("gravel", "color"): 80, ("grass", "color"): 80, ("gravel", "normal"): 90, ("grass", "normal"): 88}.get(
                (name, suf), 95
            ),
            method=6,
            **({"alpha_quality": 100} if over is not None else {}),
        )

    w(color, "color", CS, alpha)
    if normal is not None:
        w(normal, "normal", CS)
    if orm is not None:
        w(orm, "orm", DS)
    m = color.reshape(-1, 3).mean(0) * 255
    print(f"  ground_{name}: tile {tile_m} m, mean sRGB ({m[0]:.0f},{m[1]:.0f},{m[2]:.0f})")
    return tile_m


# albedo targets (sRGB): the tour's sunlit values (grass ~172,162,136; trap a little lighter and yellower) brought to
# albedo by the game's exposure (calibrated by rendering in the game renderer: see TARGET notes in build3d)
# (calibrated in the game renderer against the 2026 pole onboard, each surface relative to the road in the
# same frame: grass/road 1.79/1.57/1.07, gravel/road 1.72/1.67/1.43, road neutral; the game's sky light adds blue)
# (grass still rendered blue-high 1.71/1.53/1.21 vs the real 1.79/1.57/1.07; gravel B a touch high)
# (re-anchored on the white kerb paint in the 2026 onboard, not the road, whose dark tones the
# TV curve lifts: grass/white 0.78/0.68/0.47 (ours 0.73/0.61/0.32: mustard), gravel/white 0.86/0.81/0.65 (ours 0.72/0.67/0.52))
# real gravel is a pale, nearly neutral grey-beige, hue
# 1 : 0.93-0.98 : 0.80-0.88 in three sources (2026 pole pd_053, F1 Academy qc_075 / qc_079, 2025 pole qa_055); ours
# rendered 1 : 0.95 : 0.74 in the game: blue up. lawn (new): the mown green verge of the main straight (qc_011, sun)
# (whole lap against the 2026 pole onboard, patches normalised on the same sky) the road rendered at 0.55 of the real
# brightness and bluish, the grass too orange (real / ours 1.25 : 1.51 : 1.85 linear), the run-off asphalt at 0.7
# track: 1 / 0.76 brighter than the road looks (93, 95, 89): build3d.ground_var takes it back, so scrapes can be paler than the road
# (271 frames of the lap: road / grass 0.39 linear in the onboard, ours 0.35: the road 12 % lighter)
# (217 posed frames, the same pixels in both: grass 0.79/0.81/0.94 of ours, gravel 0.73/0.85/0.88; from above the concrete was near white)
# (in the real game under WebGPU at midday) everything pale burnt out to one cream; brought down to what these grounds
# (80 frames of the pole lap against the real game at midday) grass paler and less yellow; the road 0.6 and the run-offs 0.78 of what they were (build3d)
# reflect: dry grass 0.20, gravel 0.29, concrete 0.30, lawn 0.13
TARGET = {
    "grass": (136, 134, 101),
    "gravel": (169, 159, 130),
    "lawn": (84, 112, 42),
    "runoff": (112, 112, 108),
    "pit": (74, 70, 65),
    "concrete": (154, 149, 138),
    "track": (104, 105, 103),
    "runoff_dark": (84, 84, 84),
}
tiles = {}


# grass: 12 m bombed from the two scans, dry straw with green in it, no blotch larger than ~0.5 m left in the
# tile (the slow change over the site is in the vertex colours); its own fine normals, whose average is exactly flat
def level(n):
    v = n * 2 - 1
    v[..., 0] -= v[..., 0].mean()
    v[..., 1] -= v[..., 1].mean()
    v /= np.linalg.norm(v, axis=2, keepdims=True)
    return v * 0.5 + 0.5


_a = bomb(
    {"col": load("withered_grass", "Diffuse"), "nor": load("withered_grass", "nor_gl"), "arm": load("withered_grass", "arm")},
    2.0,
    12.0,
    1.1,
    21,
)
_b = bomb({"col": load("leafy_grass", "Diffuse"), "nor": load("leafy_grass", "nor_gl")}, 2.0, 12.0, 1.0, 22)
a = regrade(flatten(_a["col"], 12.0, 0.5), TARGET["grass"], 0.85)
b = regrade(flatten(_b["col"], 12.0, 0.5), tuple(np.array(TARGET["grass"]) * (0.80, 0.97, 0.72)), 0.85)
wgt = np.clip((noise(3, 40) - 0.35) * 1.6, 0, 1)[..., None] * 0.6
orm = _a["arm"]
orm[..., 1] = np.clip(orm[..., 1] * 0.3 + 0.7, 0, 1)
orm[..., 2] = 0
import grain_tile as GRAIN

_c, _nr = GRAIN.grass(regrade(a * (1 - wgt) + b * wgt, TARGET["grass"], 1.0), level(_a["nor"] * (1 - wgt) + _b["nor"] * wgt), 12.0)
tiles["grass"] = save("grass", _c, level(_nr), orm, 12.0, GRAIN.overgrown("grass", 1280, 12.0))  # tufts; alpha: the ragged edge (fringe.py)


# gravel, run-off, pit and concrete: larger tiles bombed from the scans (bomb: no internal repeat at
# the scan's 2-4 m; the tile itself repeats at 8-9 m, broken further by the vertex colours and the game's own
# stochastic surface detail on top, by material name)
def scan(k, reps=1):
    return {"col": load(k, "Diffuse"), "nor": load(k, "nor_gl"), "arm": load(k, "arm")}


def bombed(name, k, src_m, out_m, cell_m, seed, target, keep, flat_keep_m=0.6, bump_keep_m=None):
    b = bomb(scan(k), src_m, out_m, cell_m, seed)
    if bump_keep_m:
        v = flatten(b["nor"], out_m, bump_keep_m) * 2 - 1
        v[..., 2] = np.sqrt(np.clip(1 - v[..., 0] ** 2 - v[..., 1] ** 2, 0.05, 1))
        b["nor"] = v * 0.5 + 0.5
    col = regrade(flatten(b["col"], out_m, flat_keep_m), target, keep)
    orm = b["arm"]
    orm[..., 2] = 0
    return save(name, col, level(b["nor"]), orm, out_m)


_b = bomb(scan("gravel_floor"), 2.25, 12.0, 0.9, 11)
_v = flatten(_b["nor"], 12.0, 0.13) * 2 - 1
_v[..., 2] = np.sqrt(np.clip(1 - _v[..., 0] ** 2 - _v[..., 1] ** 2, 0.05, 1))
_b["arm"][..., 2] = 0
_c, _nr = GRAIN.gravel(regrade(flatten(_b["col"], 12.0, 0.16), TARGET["gravel"], 1.0), _v * 0.5 + 0.5, 12.0)
tiles["gravel"] = save(
    "gravel", _c, level(_nr), _b["arm"], 12.0, GRAIN.overgrown("gravel", 1280, 12.0)
)  # hollows and heaps of 10-30 cm, nothing broader (grain_tile.py): as stony as five helicopter shots show it
_b = bomb(
    {"col": load("leafy_grass", "Diffuse"), "nor": load("leafy_grass", "nor_gl"), "arm": load("leafy_grass", "arm")}, 2.0, 8.0, 1.0, 23
)
_b["arm"][..., 2] = 0
tiles["lawn"] = save(
    "lawn", regrade(flatten(_b["col"], 8.0, 0.4), TARGET["lawn"], 0.7), level(_b["nor"]), _b["arm"], 8.0
)  # short mown grass


def crisp(seed, target, keep, bump, lo, hi, rk):
    """(seen in the real game in a low sun) rolled asphalt with crisp stones and nothing broader than a hand in it: colour, bumps and
    gloss are all high-passed, so no smudges, no folds, no clouds. 6 m tile"""
    b = bomb(scan("asphalt_track"), 2.0, 6.0, 1.0, seed)
    o = b["arm"]
    o[..., 2] = 0
    r = flatten(o[..., 1:2], 6.0, 0.10)[..., 0]
    o[..., 1] = np.clip(rk + (r - r.mean()) * 0.5, lo, hi)
    v = flatten(b["nor"], 6.0, 0.10) * 2 - 1
    v[..., 2] = np.sqrt(np.clip(1 - v[..., 0] ** 2 - v[..., 1] ** 2, 0.05, 1))
    c = flatten(b["col"], 6.0, 0.14)
    return (regrade(c, target, keep) if target else c), level(flat_normal(v * 0.5 + 0.5, bump)), o


import asphalt_tile as AT

_c, _nr, orm = crisp(12, TARGET["runoff"], 1.3, 1.3, 0.80, 0.98, 0.90)
_x2 = lambda a: np.tile(a, (2, 2, 1))
tiles["runoff"] = save(
    "runoff", _x2(AT.tile(_c, **AT.RUNOFF)), _x2(_nr), _x2(orm), 12.0
)  # (the fresh dark run-off is the same tile, tinted: build3d)
tiles["pit"] = bombed("pit", "asphalt_pit_lane", 2.0, 8.0, 1.0, 13, TARGET["pit"], 1.0)
tiles["concrete"] = bombed("concrete", "concrete_floor_01", 2.0, 8.0, 1.0, 14, TARGET["concrete"], 0.35)

# track asphalt: its own grain and bumps (the game's detail by name made fish scales of it in a low sun)
# asphalt_tile.py: stones one can see, streaks along the road
_c, _nr, orm = crisp(24, TARGET["track"], 1.5, 1.5, 0.78, 0.96, 0.86)
tiles["track"] = save("track", AT.tile(_c, **AT.ROAD), _nr, orm, 6.0)

# paving-block grid (own work over the concrete scan): the open concrete blocks along T11's outer edge (pg_005-013):
# pale bars 6 cm wide round staggered 14 x 26 cm holes with dark earth in them. 3.2 m tile
_n = CS
_y, _x = (np.mgrid[0:_n, 0:_n] + 0.5) / _n
_cu, _cv = 10, 16
_row = np.floor(_y * _cv)
_fu = (_x * _cu + 0.5 * (_row % 2)) % 1
_fv = (_y * _cv) % 1
_du = (0.5 - np.abs(_fu - 0.5)) * 3.2 / _cu
_dv = (0.5 - np.abs(_fv - 0.5)) * 3.2 / _cv
_e = np.minimum(_du - 0.03, _dv - 0.03)  # metres inside the hole
_h = np.clip(_e / 0.012 + 0.5, 0, 1)[..., None]
_cc = regrade(flatten(tiled(load("concrete_floor_01", "Diffuse"), 2, CS), 3.2), (150, 146, 136), 0.8)
_ee = regrade(flatten(tiled(load("withered_grass", "Diffuse"), 2, CS), 3.2), (84, 95, 52), 0.7)
_z = -_h[..., 0] * 5.0
_gx, _gy = (np.roll(_z, -1, 1) - np.roll(_z, 1, 1)), (np.roll(_z, -1, 0) - np.roll(_z, 1, 0))
_nr = np.dstack([-_gx, _gy, np.ones_like(_z) * 2.0])
_nr /= np.linalg.norm(_nr, axis=2, keepdims=True)
_ro = np.dstack([1 - 0.35 * _h[..., 0], np.full((_n, _n), 0.92), np.zeros((_n, _n))]).astype(np.float32)
tiles["paving"] = save("paving", _cc * (1 - _h) + _ee * _h, _nr * 0.5 + 0.5, _ro, 3.2)

(OUT / "ground_tiles.json").write_text(json.dumps({**json.loads((OUT / "ground_tiles.json").read_text()), **tiles}, indent=1))

# paint detail: the run-off asphalt's grain as a near-white map, tinted by the paint colour (baseColorFactor), so
# painted run-off shows the asphalt under the paint (paint fills the pores: lower contrast than bare asphalt)
r, _nr, orm = crisp(
    25, None, 1.0, 0.9, 0.82, 0.96, 0.89
)  # matte gritty run-off paint: a smoother one mirrored the sky at the grazing angle and read grey-mint
lum = r.mean(2, keepdims=True)
lum = 1 + (lum / lum.mean() - 1) * 0.7
tiles["paint"] = save("paint", np.clip(np.repeat(lum, 3, 2) * 0.93, 0, 1), _nr, orm, 6.0)
(OUT / "ground_tiles.json").write_text(json.dumps({**json.loads((OUT / "ground_tiles.json").read_text()), **tiles}, indent=1))
