"""Soft large-scale shade on the ground: how much of the sky every spot sees past the stands, buildings,
banks, trees and walls, traced once for the GP and kept in parts/shade.npz; build3d.ground_var multiplies it into the
grass picture and the ground's vertex colours (the game's own screen-space shade only reaches a metre or two).
  python3 shade.py            same file for every layout (the venue shares its ground pictures)"""

import json, time
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
OUT = V2 / "parts/shade.npz"
RAYS, REACH, STEP, LOW = 48, 70.0, 0.9, 0.52  # rays a spot, metres looked, metres a texel, the darkest it gets


def _walls():
    """the walls as plain upright strips, 1.1 m high"""
    import barriers as BR, frame as FR

    N = json.loads((V2 / "out/roads2d.json").read_text())
    V, F, n = [], [], 0
    for r in BR.lines(N):
        if r.get("only_layout") not in (None, "shanghai"):
            continue
        p = np.array(r["pts"], float)
        q = np.c_[p[:, 0], -p[:, 2]] if p.shape[1] == 3 else p[:, :2]
        z = FR.height(q)
        k = len(q)
        V.append(np.r_[np.c_[q, z - 0.3], np.c_[q, z + 1.1]])
        i = np.arange(k - 1)
        F += [np.c_[i, i + 1, i + k] + n, np.c_[i + 1, i + k + 1, i + k] + n]
        n += 2 * k
    return np.concatenate(V), np.concatenate(F)


def _trees():
    """every tree as an eight-sided crown (they let light through: counted at 70 %)"""
    import trees as T, frame as FR

    S = T.spots()
    xy = np.array([s[:2] for s in S])
    h = np.array([s[2] for s in S])
    q = FR.to_m(xy)
    z = FR.height(q) + T.on_bank(xy)
    o = np.array([[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], float) * [0.27, 0.27, 0.42]
    f = np.array([[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [1, 0, 5], [2, 1, 5], [3, 2, 5], [0, 3, 5]])
    c = np.c_[q, z + 0.55 * h]
    V = (c[:, None] + o[None] * h[:, None, None]).reshape(-1, 3)
    return V, (f[None] + 6 * np.arange(len(h))[:, None, None]).reshape(-1, 3)


def main():
    from embreex import rtcore_scene as rs
    from embreex.mesh_construction import TriangleMesh
    from concurrent.futures import ThreadPoolExecutor
    import buildings as B, frame as FR

    t = time.time()
    m = B.build()
    V, F, n = [], [], 0
    for key in sorted(m.d):
        v, _, _, f = (np.concatenate(q) for q in m.d[key][:4])
        g = B.O + v[:, :1] * B.E + v[:, 1:2] * B.L
        V.append(np.c_[g[:, 0], g[:, 1], v[:, 2] + B.BASE])
        F.append(f + n)
        n += len(v)
    import banks

    for _, v, _, f, _ in banks.meshes():
        V.append(np.c_[v[:, 0], -v[:, 2], v[:, 1]])
        F.append(f + n)
        n += len(v)
    V, F = np.concatenate(V), np.concatenate(F)
    wv, wf = _walls()
    solid = (np.r_[V, wv], np.r_[F, wf + len(V)])
    crown = _trees()
    c0 = np.array([0.0, 0.0, 0.0])
    lap = FR.to_m(np.array(json.loads((V2 / "out/roads2d.json").read_text())["roads"]["GP"]["centre"], float)[:, :2])
    x0, y0 = lap.min(0) - 170
    x1, y1 = lap.max(0) + 170
    nx, ny = int((x1 - x0) / STEP) + 1, int((y1 - y0) / STEP) + 1
    X, Y = np.meshgrid(x0 + STEP * np.arange(nx), y0 + STEP * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    Z = FR.height(Q) + 0.15
    from scipy.interpolate import RegularGridInterpolator as RG

    W_ = (Q - FR.MC) @ np.linalg.inv(FR.MM.T)
    up = np.zeros(len(Q))  # on the banks the ground is the bank's own surface
    for _, xs, ys, z, _d in banks.fields():
        up = np.maximum(up, RG((ys, xs), z, bounds_error=False, fill_value=0.0)(W_[:, ::-1]))
    Z += up + 0.10 * (up > 0)
    rng = np.random.default_rng(4)
    u = (np.arange(RAYS) + 0.5) / RAYS
    ph = np.arange(RAYS) * 2.399963
    r_ = np.sqrt(u)
    H = np.c_[r_ * np.cos(ph), r_ * np.sin(ph), np.sqrt(1 - u)]
    turn = rng.random(len(Q)) * 2 * np.pi

    def scene(v, f):
        s = rs.EmbreeScene()
        TriangleMesh(s, (v - c0)[f].astype(np.float32))
        return s

    vis = np.ones(len(Q))
    for (v, f), w in ((solid, 1.0), (crown, 0.7)):
        s = scene(v, f)
        hid = np.zeros(len(Q))

        def one(a):
            b = min(a + 8000, len(Q))
            cs, sn = np.cos(turn[a:b])[:, None], np.sin(turn[a:b])[:, None]
            D = (
                np.stack(
                    [
                        H[None, :, 0] * cs - H[None, :, 1] * sn,
                        H[None, :, 0] * sn + H[None, :, 1] * cs,
                        np.broadcast_to(H[None, :, 2], (b - a, RAYS)),
                    ],
                    -1,
                )
                .reshape(-1, 3)
                .astype(np.float32)
            )
            O = np.repeat(np.c_[Q[a:b], Z[a:b]], RAYS, 0).astype(np.float32)
            d = np.full(len(O), REACH, np.float32)
            hid[a:b] = (s.run(O, D, dists=d) >= 0).reshape(-1, RAYS).mean(1)

        with ThreadPoolExecutor(6) as ex:
            list(ex.map(one, range(0, len(Q), 8000)))
        vis *= 1 - w * hid
    from scipy.ndimage import gaussian_filter

    fine = gaussian_filter(vis.reshape(ny, nx), 0.9)
    wide = gaussian_filter(fine, 4.0 / STEP)  # wide: for surfaces coloured by their few corner points
    np.savez_compressed(
        OUT, x0=x0, y0=y0, step=STEP, fine=np.round(fine * 255).astype(np.uint8), wide=np.round(wide * 255).astype(np.uint8)
    )
    print(
        f"shade: {nx} x {ny} at {STEP} m, {len(solid[1]) + len(crown[1])} triangles, mean {fine.mean():.3f}, p1 {np.percentile(fine, 1):.2f} ({time.time() - t:.0f} s)"
    )


_D = None


def at(P, wide=False):
    """0.52..1 for points P (metres: east, north)"""
    global _D
    if _D is None:
        z = np.load(OUT)
        _D = {k: z[k] for k in z.files}
    from scipy.ndimage import map_coordinates

    P = np.asarray(P, float)
    v = map_coordinates(
        _D["wide" if wide else "fine"].astype(np.float32) / 255,
        [(P[:, 1] - _D["y0"]) / _D["step"], (P[:, 0] - _D["x0"]) / _D["step"]],
        order=1,
        cval=1.0,
    )
    return LOW + (1 - LOW) * np.clip(v, 0, 1)


if __name__ == "__main__":
    main()
