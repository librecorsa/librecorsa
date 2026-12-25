"""Redraw a livery made for another car's UV layout onto the Porsche 911 RSR's own paint texture (2048 px).

  node scripts/cars/livery-redraw/dump_paint_mesh.mjs public/cars/porsche-911-rsr/model/porsche-911-rsr.glb mesh.json mm_ext
  uv run --python 3.14 --no-project --with numpy --with opencv-python-headless --with scipy python -I \\
    scripts/cars/livery-redraw/redraw_porsche_911_rsr.py mesh.json <livery folder> \\
    scripts/cars/livery-redraw/porsche-911-rsr-manthey-grello.json \\
    public/cars/porsche-911-rsr/skins/manthey_grello/vehicle_exterior_mm_ext.jpg

The livery folder holds the set's two 4096 px layers, `decals.png` and `sponsors.png` (sponsors over decals, both over
the base colour). That sheet is an unfolded body: the plan view along its middle row (`yc`), the car's left side below
it reading normally, the right side above it turned 180 degrees, the front to the left (`x`), plus separate panels for
the wing and the rear bumper.

Each RSR texel's 3D point is put on the sheet by its distance along the body (`z`) and the arc length `s` across the
body's cross-section from the centreline over the top and down the side, so a decal keeps its size over the shoulder.
A thin-plate spline through landmark pairs (`centreZ`, `side`: wheel arches, the door's rows of plate and sill) bends
that to the other car's proportions. The wing, sills, rear bumper and a bonnet number take their own simple maps, and
the config cleans what belonged to the other body (carbon trims, vents, arch liners) off the sheet first.
"""
import json
import sys

import cv2
import numpy as np
from scipy import ndimage
from scipy.interpolate import RBFInterpolator

N = 2048
# Cross-section table: z every 2 cm, angle phi (from straight up about a line at height YA) every degree
YA = 0.35
ZB = np.arange(-2.46, 2.47, 0.02)
# The body islands whose outline makes the cross-section (wing, mirrors and small parts left out)
HULL_ISLANDS = [1, 6, 15, 17, 21, 25, 43, 44, 55, 56, 57, 58, 63]


def raster(meshes):
    """Per texel of the paint texture: 3D point, face normal, coverage; UV islands labelled"""
    pos = np.zeros((N, N, 3), np.float32)
    nrm = np.zeros((N, N, 3), np.float32)
    cov = np.zeros((N, N), np.uint8)
    for m in meshes:
        P = np.array(m["P"], np.float32).reshape(-1, 3)
        U = np.mod(np.array(m["U"], np.float32).reshape(-1, 2), 1.0) * N
        for t in np.array(m["idx"]).reshape(-1, 3):
            a, b, c = U[t]
            pa, pb, pc = P[t]
            n = np.cross(pb - pa, pc - pa)
            ln = np.linalg.norm(n)
            if ln == 0:
                continue
            n /= ln
            x0, y0 = np.floor(np.minimum(np.minimum(a, b), c)).astype(int)
            x1, y1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int)
            x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, N - 1), min(y1, N - 1)
            if x1 < x0 or y1 < y0:
                continue
            ys, xs = np.mgrid[y0 : y1 + 1, x0 : x1 + 1].astype(np.float32) + 0.5
            d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if abs(d) < 1e-9:
                continue
            w0 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / d
            w1 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / d
            w2 = 1 - w0 - w1
            inside = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
            if not inside.any():
                continue
            p = w0[..., None] * pa + w1[..., None] * pb + w2[..., None] * pc
            sl = (slice(y0, y1 + 1), slice(x0, x1 + 1))
            pos[sl][inside] = p[inside]
            nrm[sl][inside] = n
            cov[sl][inside] += 1
    k = cv2.dilate((cov > 0).astype(np.uint8), np.ones((3, 3), np.uint8))
    _, lab = cv2.connectedComponents(k, connectivity=8)
    return pos, nrm, cov, lab


def hull_table(pos, cov, lab):
    """R[z, phi]: outermost radius of the body; S[z, phi]: arc length from the centreline along that outline"""
    P = pos[np.isin(lab, HULL_ISLANDS) & (cov > 0)]
    ax = np.abs(P[:, 0])
    r = np.hypot(ax, P[:, 1] - YA)
    zi = np.clip(np.round((P[:, 2] - ZB[0]) / 0.02).astype(int), 0, len(ZB) - 1)
    pi = np.clip(np.round(np.degrees(np.arctan2(ax, P[:, 1] - YA))).astype(int), 0, 180)
    R = np.zeros((len(ZB), 181), np.float32)
    np.maximum.at(R, (zi, pi), r)
    S = np.zeros_like(R)
    ph = np.radians(np.arange(181))
    for k in range(len(ZB)):
        idx = np.nonzero(R[k] > 0)[0]
        if len(idx) < 2:
            continue
        rr = np.interp(np.arange(181), idx, R[k, idx])
        hx, hy = rr * np.sin(ph), rr * np.cos(ph)
        S[k] = np.concatenate([[hx[0]], hx[0] + np.cumsum(np.hypot(np.diff(hx), np.diff(hy)))])
    good = S.max(1) > 0
    for j in range(181):
        S[:, j] = np.interp(np.arange(len(ZB)), np.nonzero(good)[0], S[good, j])
    return R, ndimage.uniform_filter1d(S, 5, axis=0)


def main():
    mesh_path, livery_dir, cfg_path, out_path = sys.argv[1:5]
    cfg = json.load(open(cfg_path))
    meshes = [m for m in json.load(open(mesh_path)) if "mm_ext" in m["texture"]]
    pos, nrm, cov, lab = raster(meshes)
    R, S = hull_table(pos, cov, lab)
    valid = cov > 0
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ax, ay, az = np.abs(nrm[..., 0]), np.abs(nrm[..., 1]), np.abs(nrm[..., 2])

    def row(zv):
        k = min(max(int(round((zv - ZB[0]) / 0.02)), 0), len(ZB) - 1)
        for d in range(30):  # the nearest row with a body
            for kk in (k - d, k + d):
                if 0 <= kk < len(ZB) and (R[kk] > 0).sum() > 5:
                    idx = np.nonzero(R[kk] > 0)[0]
                    return kk, np.interp(np.arange(181), idx, R[kk, idx])

    def s_side(zv, yv):  # arc length to the flank's point at height yv
        k, rr = row(zv)
        ph = np.arange(40, 140.01, 0.25)
        hy = np.interp(ph, np.arange(181), rr) * np.cos(np.radians(ph)) + YA
        return float(np.interp(ph[np.argmin(np.abs(hy - yv))], np.arange(181), S[k]))

    X0, KX, Z0, YC = cfg["x0"], cfg["kx"], cfg["z0"], cfg["yc"]
    Xz = lambda zv: X0 + KX * (Z0 - zv)
    src, dst = [], []
    for zv, X in cfg["centreZ"]:
        src.append((zv, 0.0))
        dst.append((X, YC))
    for zv, yv, X, Y in cfg["side"]:
        src.append((zv, s_side(zv, yv)))
        dst.append((X if X is not None else Xz(zv), Y))
    src, dst = np.array(src), np.array(dst)
    base_map = lambda q: np.c_[Xz(q[:, 0]), np.full(len(q), YC)]
    rbf = RBFInterpolator(src, dst - base_map(src), kernel="thin_plate_spline", smoothing=cfg["smooth"])

    ph = np.degrees(np.arctan2(np.abs(x), y - YA))
    s = ndimage.map_coordinates(S, [((z - ZB[0]) / 0.02).ravel(), ph.ravel()], order=1, mode="nearest").reshape(z.shape)
    idx = np.nonzero(valid)
    q = np.c_[z[idx], s[idx]]
    res = np.zeros((len(q), 2), np.float32)
    for i in range(0, len(q), 200000):
        res[i : i + 200000] = rbf(q[i : i + 200000])
    MX = np.zeros(z.shape, np.float32)
    MY = np.zeros(z.shape, np.float32)
    MX[idx] = Xz(q[:, 0]) + res[:, 0]
    MY[idx] = np.where(x[idx] >= 0, YC + res[:, 1], YC - res[:, 1])  # left side below the middle row, right above

    # The sheet: sponsors over decals over the base colour
    def rgba(name):
        im = cv2.imread(f"{livery_dir}/{name}", cv2.IMREAD_UNCHANGED)
        return np.concatenate([im[..., 2::-1], im[..., 3:]], -1).astype(np.float32)

    dec, spo = rgba("decals.png"), rgba("sponsors.png")
    sa, da = spo[..., 3:] / 255, dec[..., 3:] / 255
    oa = sa + da * (1 - sa)
    oc = (spo[..., :3] * sa + dec[..., :3] * da * (1 - sa)) / np.maximum(oa, 1e-6)
    base = np.array(cfg["base"], np.float32)
    sheet = oc * oa + base * (1 - oa)
    for x0, y0, x1, y1 in cfg["rot180"]:  # lettering the other car carries on a vertical face, here on a flat one
        sheet[y0:y1, x0:x1] = sheet[y0:y1, x0:x1][::-1, ::-1].copy()
    for x0, y0, x1, y1 in cfg["blank"]:
        sheet[y0:y1, x0:x1] = base
    # The body part of the sheet: the other car's carbon trims, vents and wedges (thick black shapes) and its purple
    # arch liners go to the base colour, except inside the protected boxes (plates, lettering, QR codes) and their
    # mirrored copies on the right side
    cl = cfg["clean"]
    body = sheet[: cl["ymax"]]
    dark = (body.mean(-1) < cl["dark"]).astype(np.uint8)
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (cl["open"], cl["open"]))
    thick = cv2.dilate(cv2.morphologyEx(dark, cv2.MORPH_OPEN, ker), np.ones((5, 5), np.uint8)) & dark
    r, g, b = body[..., 0], body[..., 1], body[..., 2]
    kill = (thick > 0) | ((b > g + 25) & (r > g + 10))
    kill = cv2.dilate(kill.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    prot = np.zeros(kill.shape, bool)
    for x0, y0, x1, y1 in cl["protect"]:
        prot[y0:y1, x0:x1] = True
        if y0 > YC:
            prot[2 * YC - y1 : 2 * YC - y0, x0 - 16 : x1 - 16] = True
    body[kill & ~prot] = base

    out = cv2.remap(sheet, MX, MY, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    def samp(u, v):
        return np.stack([ndimage.map_coordinates(sheet[..., c], [v, u], order=1, mode="nearest") for c in range(3)], -1)

    for w in cfg["wing"]:  # span -> sheet u, chord -> sheet v
        m = np.isin(lab, w["labels"]) & valid
        u = w["u0"] + (w["xL"] - x[m]) / (2 * w["xL"]) * (w["u1"] - w["u0"])
        v = w["v0"] + (w["zF"] - z[m]) / (w["zF"] - w["zR"]) * (w["v1"] - w["v0"])
        out[m] = samp(u, v)
    for sl in cfg["sill"]:  # the sponsor strip along each sill, the right one from the turned panel
        m = np.isin(lab, sl["labels"]) & valid
        u = sl["u0"] + (sl["z0"] - z[m]) / (sl["z0"] - sl["z1"]) * (sl["u1"] - sl["u0"])
        v = sl["v0"] + (sl["yTop"] - y[m]) / (sl["yTop"] - sl["yBot"]) * (sl["v1"] - sl["v0"])
        if sl.get("mirror"):
            u, v = u - 16, 2 * YC - v
        out[m] = samp(u, v)
    for st in cfg["stamps"]:  # a block of the sheet placed rigidly: its text along +z, its top toward +x
        m = np.isin(lab, st["labels"]) & valid & (ay > np.maximum(ax, az))
        u = st["cx"] + (z - st["zc"]) * st["k"]
        v = st["cy"] - (x - st["xc"]) * st["k"]
        m &= (np.abs(u - st["cx"]) <= st["w"] / 2) & (np.abs(v - st["cy"]) <= st["h"] / 2)
        out[m] = samp(u[m], v[m])
    for sc in cfg["solid"]:
        out[np.isin(lab, sc["labels"]) & valid] = np.array(sc["rgb"], np.float32)
    rb = cfg["rear"]  # the rear bumper, its sides unrolled beside its back
    m = (lab == rb["label"]) & valid
    xe = np.sign(x[m]) * (np.abs(x[m]) + np.maximum(0, z[m] - rb["zc"]))
    out[m] = samp(rb["xc"] - rb["ku"] * xe, rb["v0"] + rb["kv"] * (rb["y0"] - y[m]))
    fb = cfg["front"]  # the front bumper's forward faces: base colour over a black lip
    m = np.isin(lab, fb["labels"]) & valid & (az > ax) & (az > ay * 0.7)
    lo = m & (y < fb["lipY"])
    out[m & ~lo] = base
    out[lo] = np.array(fb["lipRGB"], np.float32)

    out[~valid] = 0
    _, (iy, ix) = ndimage.distance_transform_edt(~valid, return_indices=True)  # pad the islands' edges
    out = 255 * (np.clip(out[iy, ix], 0, 255) / 255) ** cfg["gamma"]
    cv2.imwrite(out_path, cv2.cvtColor(np.clip(out, 0, 255).astype(np.uint8), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
    fit = base_map(src) + rbf(src)
    print(f"{len(src)} landmarks, largest fit error {np.abs(fit - dst).max():.1f} px → {out_path}")


if __name__ == "__main__":
    main()
