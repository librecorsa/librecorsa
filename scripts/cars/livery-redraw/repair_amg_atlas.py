"""Repair an AMG GT3 projection-atlas livery (2048 px, `PORTED_PROJECTION` in src/lib/render/livery-projection.ts)
whose side number plates were each cut in half at the door's front seam, then clear the atlas's isolated speckles:

  uv run --python 3.14 --no-project --with numpy --with opencv-python-headless python -I \\
    scripts/cars/livery-redraw/repair_amg_atlas.py <atlas.webp> scripts/cars/livery-redraw/amg-verstappen-daytona.json <out.webp>

Panels: L = the left side, rows 832..1280 (front at u=0); Ru = the right side, rows 1280..1728 (front at u=1); both
read correctly as stored. Each side kept a different half of its plate: Ru its reading-left part, L its reading-right.
The whole plate is spliced in Ru's frame band by band (header, digits, sponsor strip), each band at its own pair of
columns, missing letters redrawn where the config says (`draw`), and put on both sides; with `plateAtMirror` the left
side's copy goes where the right side's plate is, mirrored across the car. The left door behind the plate takes the
right side's graphics, mirrored (`polyFillL`), so its two halves match. With `wingPanel`, the rear wing's art moves to the
wing's own panel and the boot lid below it takes its paint (see the step at the end).
"""

import sys, json, numpy as np, cv2
src_path, cfg_path, out_path = sys.argv[1:4]
cfg = json.loads(open(cfg_path).read())
img = cv2.cvtColor(cv2.imread(src_path, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
L = img[832:1280].copy(); Ru = img[1280:1728].copy()
k = cfg['scale']                     # Ru px per L px
LyTop, RyTop = cfg['top']            # plate top edge rows in L and Ru
def r2l_y(ry): return LyTop + (ry - RyTop) / k
def l2r_y(ly): return RyTop + (ly - LyTop) * k

def sample(src, xs, ys):
    return cv2.remap(src, xs.astype(np.float32), ys.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

# Full plate in the Ru frame
H, W = 448, 2048
gy, gx = np.mgrid[0:H, 0:W].astype(np.float32)
fullR = Ru.copy()
for b in cfg['bands']:                  # {ry0, ry1, splitR, splitL}
    ry0, ry1, sR, sL = b['ry0'], b['ry1'], b['splitR'], b['splitL']
    ly0, ly1 = b.get('ly0', r2l_y(ry0)), b.get('ly1', r2l_y(ry1)); kb = b.get('kx', k)
    rows = slice(ry0, ry1); cols = slice(sR, W)
    lx = sL + (gx[rows, cols] - sR) / kb; ly = ly0 + (gy[rows, cols] - ry0) * (ly1 - ly0) / (ry1 - ry0)
    fullR[rows, cols] = sample(L, lx, ly)
def ss_draw(canvas, x0, y0, x1, y1, fn, ss=4):
    # supersampled drawing of shapes  blended with colours over canvas[y0:y1, x0:x1]
    h, w = y1 - y0, x1 - x0
    for colour, shapes in fn:
        m = np.zeros((h * ss, w * ss), np.uint8)
        for kind, pts in shapes:
            p = (np.array(pts, np.float32) - [x0, y0]) * ss
            if kind == 'poly': cv2.fillPoly(m, [p.astype(np.int32)], 255, cv2.LINE_AA)
        a = cv2.resize(m, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)[..., None] / 255
        canvas[y0:y1, x0:x1] = (canvas[y0:y1, x0:x1] * (1 - a) + np.array(colour, np.float32) * a).astype(np.uint8)
def rect(x0, y0, x1, y1): return ('poly', [[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
for job in cfg.get('draw', []):
    if job['kind'] == 'shift':          # shift a band's columns right, filling the gap with a colour
        y0, y1, x0, dx = job['y0'], job['y1'], job['x0'], job['dx']
        fullR[y0:y1, x0 + dx:] = fullR[y0:y1, x0:W - dx].copy(); fullR[y0:y1, x0:x0 + dx] = job['fill']
    elif job['kind'] == 'shapes':
        ss_draw(fullR, *job['box'], [(c, [('poly', r) if isinstance(r[0], list) else rect(*r) for r in rs]) for c, rs in job['layers']])
quadR = np.array(cfg['quadR'], np.int32)
pmR = np.zeros((H, W), np.uint8); cv2.fillPoly(pmR, [quadR], 255)
# Full plate in the L frame (inverse of the same bands)
fullL = L.copy()
pmL = np.zeros((H, W), np.uint8)
for b in cfg['bands']:
    ry0, ry1, sR, sL = b['ry0'], b['ry1'], b['splitR'], b['splitL']
    fy0, fy1 = b.get('ly0', r2l_y(ry0)), b.get('ly1', r2l_y(ry1)); kb = b.get('kx', k)
    rows = slice(int(round(fy0)), int(round(fy1)))
    rx = sR + (gx[rows] - sL) * kb; ry = ry0 + (gy[rows] - fy0) * (ry1 - ry0) / (fy1 - fy0)
    fullL[rows] = sample(fullR, rx, ry)
    pmL[rows] = sample(pmR, rx, ry)
# Left fender fill from the mirrored right side (graphics only, no text there), then the plates
Rm = Ru[:, ::-1]
for (x0, y0, x1, y1) in cfg.get('fillL', []):
    L[y0:y1, x0:x1] = Rm[y0:y1, x0:x1]
for (x0, y0, x1, y1) in cfg.get('fillR', []):     # mirrored-left graphics onto the right side
    Ru[y0:y1, x0:x1] = L[:, ::-1][y0:y1, x0:x1]
for poly in cfg.get('polyFillL', []):
    pm = np.zeros((H, W), np.uint8); cv2.fillPoly(pm, [np.array(poly, np.int32)], 255)
    L[pm > 0] = np.ascontiguousarray(Rm)[pm > 0]
for (x0, y0, x1, y1) in cfg.get('unmirrorL', []):   # text in the mirrored fill: the right side's own, readable
    L[y0:y1, x0:x1] = Ru[y0:y1, W - x1:W - x0]
if cfg.get('plateAtMirror'):
    # the readable plate (not flipped) where the right side's plate is, mirrored across the car
    rx0, rx1 = int(quadR[:, 0].min()), int(quadR[:, 0].max()) + 2
    blkM = pmR[:, rx0:rx1] > 0; lx0 = W - rx1
    dst = L[:, lx0:lx0 + (rx1 - rx0)]; dst[blkM] = fullR[:, rx0:rx1][blkM]
else:
    L[pmL > 127] = fullL[pmL > 127]
Ru[pmR > 0] = fullR[pmR > 0]
for (x0, y0, x1, y1, col) in cfg.get('paintL', []):
    L[y0:y1, x0:x1] = col
img[832:1280] = L; img[1280:1728] = Ru

# Isolated speckles: a pixel with at most 2 of its 8 neighbours near its own colour takes its 3x3 median (two passes)
img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR).astype(np.int16)
for _ in range(2):
    pad = np.pad(img, ((1, 1), (1, 1), (0, 0)), mode='edge')
    Hh, Ww = img.shape[:2]
    similar = np.zeros((Hh, Ww), np.int16)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy or dx:
                similar += (np.abs(pad[1 + dy:1 + dy + Hh, 1 + dx:1 + dx + Ww] - img).sum(-1) < 60)
    med = cv2.medianBlur(img.astype(np.uint8), 3).astype(np.int16)
    img[similar <= 2] = med[similar <= 2]

# The rear wing in its own panel (`wingPanel`, for a skin with `wingPanel: true` in src/lib/cars/gt3-skins.ts): the top
# panel paints the wing and the boot lid below it from the same texels, so the wing's art is copied, as stored, into the
# profile's wing panel (`PROCEDURAL_BODY_PROFILES["amg-gt3"].wingPanel` in src/lib/render/ported-procedural-livery.ts:
# across, the top panel's v; down, min z to wingRearZ), with a gutter of its edge pixels, and the boot gets its paint
wp = cfg.get('wingPanel')
if wp:
    px, py, pw, ph = wp['panel']; g = wp['gutter']; pad = 2
    minZ, maxZ, wingRearZ = wp['minZ'], wp['maxZ'], wp['wingRearZ']
    topW, topH = 2048, 832
    yy, xx = np.mgrid[py - g:py + ph + g, px - g:px + pw + g].astype(np.float64)
    b = np.clip((xx + 0.5 - px - pad) / (pw - 2 * pad), 0, 1)
    a = np.clip((yy + 0.5 - py - pad) / (ph - 2 * pad), 0, 1)
    u = a * (wingRearZ - minZ) / (maxZ - minZ)
    srcX = pad + u * (topW - 2 * pad) - 0.5
    srcY = pad + b * (topH - 2 * pad) - 0.5
    art = sample(img.astype(np.uint8), srcX, srcY)
    img[py - g:py + ph + g, px - g:px + pw + g] = art
    x0, y0, x1, y1 = wp['boot']['rect']
    img[y0:y1, x0:x1] = wp['boot']['colour'][::-1]
cv2.imwrite(out_path, img.astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, 90])
print('→', out_path)
