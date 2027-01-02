"""The kerb material (own work over a CC0 scan): red / white paint in 1 m blocks over real cast concrete.

Base: Poly Haven concrete_floor_01 (CC0, https://polyhaven.com/a/concrete_floor_01; the 4K diffuse, roughness and
displacement) gives the cast surface its grain, pores and relief. Over it: the paint as on the 2024 onboard (kerb red,
off-white; crisp block ends), a fine joint between the precast blocks, paint worn where tyres run (the road side) and
chipped at the block corners, rubber streaks towards the road side (all three light; the 2026 kerbs are freshly
painted and read clean and smooth from the car, pe_013-ph_061). One tile = one red + one white block (2 m) along
u, the kerb's width across v (0 = road side). Seamless along u.
   python3 v2/kerb_texture.py SRC_DIR OUT_DIR [apex]   (SRC_DIR holds concrete_floor_01_{diff,rough,disp}_4k.*)
Writes kerb_color.png, kerb_normal.png, kerb_orm.png (R = AO, G = roughness, B = metal); with "apex" the apex kerb's set
(kerb_apex_*.png): the same paint with cast transverse ribs on the raised part (every 0.25 m, saw-tooth: a slow climb
and a sharp drop), as on precast apex kerbs."""

import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, gaussian_filter1d, zoom

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
APEX = len(sys.argv) > 3 and sys.argv[3] == "apex"
PFX = "kerb_apex_" if APEX else "kerb_"
W, H = 1024, 512  # 2 m along (512 px/m), the kerb's width across
SCAN_M = 2.0  # concrete_floor_01 covers ~2 m (Poly Haven's real-world scale)
rng = np.random.default_rng(29)


def load(name, mode="L"):
    im = Image.open(src / name).convert(mode)
    return np.asarray(im, np.float32) / (65535.0 if im.mode == "I;16" else 255.0)


# crop 2 m x 1.2 m of the scan, resample to the tile
def crop(a):
    n = a.shape[0]
    ch = int(n * 1.2 / SCAN_M)
    c = a[:ch, :n]
    return zoom(c, (H / c.shape[0], W / c.shape[1]) + ((1,) if c.ndim == 3 else ()), order=1)


diff = crop(load("concrete_floor_01_diff_4k.jpg", "RGB"))
rough = crop(load("concrete_floor_01_rough_4k.jpg"))
disp = np.asarray(Image.open(src / "concrete_floor_01_disp_4k.png"), np.float32)
disp = crop(disp / disp.max())


def seamless_u(a, f=0.12):  # cross-fade the tile's ends so it repeats along the kerb
    k = int(W * f)
    w = np.linspace(0, 1, k)
    b = a.copy()
    sl = (slice(None), slice(0, k))
    tail = a[:, -k:]
    b[sl] = (tail * (1 - w)[None, :, None] + a[sl] * w[None, :, None]) if a.ndim == 3 else (tail * (1 - w)[None, :] + a[sl] * w[None, :])
    b = b[:, : W - k]  # the tail is now in the head: drop it
    return zoom(b, (1, W / b.shape[1]) + ((1,) if b.ndim == 3 else ()), order=1)


diff, rough, disp = seamless_u(diff), seamless_u(rough), seamless_u(disp)
lum = diff.mean(-1)
grain = lum / (gaussian_filter(lum, 24) + 1e-4)  # the scan's fine grain, around 1
u = (np.arange(W) + 0.5) / W
v = (np.arange(H) + 0.5) / H
U, V = np.meshgrid(u, v)
# paint: red block on u 0-0.5, white on 0.5-1; crisp ends (1.5 px anti-aliased)
px = 1.5 / W
d_end = np.minimum(np.abs(U - 0.5), np.minimum(U, 1 - U))  # distance to a block end
is_red = (U < 0.5).astype(np.float32)
edge_aa = np.clip(d_end / px, 0, 1)
RED = np.array([0.79, 0.135, 0.165])
WHT = np.array([0.91, 0.91, 0.885])  # sRGB, onboard 2024
paint = RED[None, None] * is_red[..., None] + WHT[None, None] * (1 - is_red[..., None])
# wear: paint thinned where tyres run (road side, v < 0.45) and chipped at block corners: the concrete shows through
noise = gaussian_filter(rng.normal(size=(H, W)), 2.0)
noise = (noise - noise.mean()) / noise.std()
tyre = np.clip(1 - V / 0.45, 0, 1) ** 1.5
corner = np.exp(-((d_end / 0.02) ** 2)) * np.exp(-((np.minimum(V, 1 - V) / 0.08) ** 2))
worn = np.clip((noise + 0.6 * (disp - disp.mean()) / disp.std()) * 0.5 - 2.6 + 0.9 * tyre + 1.6 * corner, 0, 1)
concrete = np.clip(diff * 0.9 + 0.08, 0, 1)
col = paint * (1 - worn[..., None]) + concrete * worn[..., None]
col *= (0.92 + 0.08 * grain)[..., None]  # the cast surface through the paint
# rubber: dark streaks along the kerb on the road side
streak = gaussian_filter1d(gaussian_filter1d(rng.normal(size=(H, W)), 1.2, axis=0), 60, axis=1, mode="wrap")
streak = np.clip((streak - 0.0) / (streak.std() * 2.5), 0, 1) * np.clip(1 - V / 0.6, 0, 1) ** 1.2
rub = 0.20 * streak
col = col * (1 - rub[..., None]) + np.array([0.05, 0.05, 0.055])[None, None] * rub[..., None]
# the joint between precast blocks at each block end: a fine dark line (4 mm)
joint = np.exp(-((d_end * W / 2.0) ** 2))
col *= (1 - 0.35 * joint)[..., None]
col *= (1 - 0.06 * np.clip((V - 0.85) / 0.15, 0, 1))[..., None]  # grime at the outer edge
# normal from the scan's displacement (+ the joints), roughness, AO
rib = np.zeros_like(U)
if APEX:  # 20 ribs a tile (one 2.5 m red + white pair: 0.25 m), raised part only
    f = (U * 20) % 1.0
    saw = np.where(f < 0.8, f / 0.8, (1 - f) / 0.2)
    rib = saw * np.clip((V - 0.28) / 0.08, 0, 1) * np.clip((0.97 - V) / 0.05, 0, 1)
    groove = np.clip((0.12 - np.minimum(f, 1 - f)) / 0.12, 0, 1) * (rib > 0)  # rubber / grime collects in the grooves
    col *= (1 - 0.06 * groove)[..., None]
h = disp * 0.8 - 0.6 * joint + 0.6 * rib
gx = np.gradient(gaussian_filter(h, 0.8), axis=1) * 6.0
gy = np.gradient(gaussian_filter(h, 0.8), axis=0) * 6.0
nrm = np.dstack([-gx, -gy, np.ones_like(h)])
nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
rgh = np.clip(0.78 + 0.25 * worn + 0.15 * rub + 0.15 * (rough - rough.mean()), 0.63, 0.97)  # matte anti-slip paint: at 0.50 the
# kerbs mirrored the sky at the driver's grazing angle (red read salmon, P v027-v029 stay strong red)
ao = np.clip(1 - 0.35 * np.clip(gaussian_filter(h, 6) - h, 0, None) * 8 - 0.3 * joint, 0.5, 1)
save = lambda a, n: Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).save(out / n, optimize=True)
save(col, PFX + "color.png")
save(nrm * 0.5 + 0.5, PFX + "normal.png")
save(np.dstack([ao, rgh, np.zeros_like(ao)]), PFX + "orm.png")
print("written", out, col.shape)
