"""The height of every road and of the ground beside it, worked out once per road network and read by frame.py.

build(): the paving off the lap gets its own height smoothed along itself, as a correction to frame.height_base; nothing on and
GP_HOLD m round the lap, whose measured heights stay exact. Kept in out/road_heights.npz.
build_smooth(): the whole ground once more, smoothed on a SM_RES m grid, for the land beside the roads. Kept in out/ground_smooth.npz.

    python3 heights.py      makes both and prints a scan of the road edges for steps and dimples"""

import json, sys
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
CACHE = V2 / "out/road_heights.npz"


SIGMA, SPREAD, GP_HOLD, RES = 10.0, 6.0, 3.0, 1.0


def build(base_height, log=print):
    """ONE height function for every surface: height = the smooth height (exact lap on the
    GP, the smooth membrane elsewhere) + a smooth correction. The correction is: on the paving off the GP, the paving's
    own height smoothed along itself (normalised Gaussian, SIGMA m) minus the first height (the terrain's bumps under a
    road taken out); zero on the GP and GP_HOLD m round it; spread off the paving with a SPREAD m Gaussian and faded
    out with the paving's coverage; read back bicubic. Both pieces are smooth, so every surface is."""
    from shapely import wkt, contains_xy
    from scipy.ndimage import gaussian_filter, distance_transform_edt

    N = json.loads((V2 / "out/roads2d.json").read_text())
    # in true metres, as base_height works: roads2d.json is in the working frame
    sys.path.insert(0, str(V2))
    import frame as _FR

    GP = _FR.mgeom(wkt.loads(N["roads"]["GP"]["poly"]))
    NET = _FR.mgeom(wkt.loads(N["network"])).buffer(0.5)
    x0, y0, x1, y1 = NET.bounds
    x0 -= 60
    y0 -= 60
    x1 += 60
    y1 += 60
    nx, ny = int((x1 - x0) / RES) + 1, int((y1 - y0) / RES) + 1
    X, Y = np.meshgrid(x0 + RES * np.arange(nx), y0 + RES * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    paved = contains_xy(NET, Q[:, 0], Q[:, 1]).reshape(ny, nx)
    inGP = contains_xy(GP, Q[:, 0], Q[:, 1]).reshape(ny, nx)
    gphold = distance_transform_edt(~inGP) * RES <= GP_HOLD
    base = np.zeros(ny * nx)
    need = (paved | gphold).ravel()
    base[need] = base_height(Q[need])
    base = base.reshape(ny, nx)
    sg = SIGMA / RES
    m = paved & ~gphold
    num = gaussian_filter(base * paved, sg)
    den = gaussian_filter(paved.astype(float), sg)
    sm = np.where(den > 1e-6, num / np.maximum(den, 1e-6), base)
    known = m | gphold
    D = np.where(m, sm - base, 0.0)  # the wanted correction where it is known
    sp = SPREAD / RES
    num = gaussian_filter(D * known, sp)
    den = gaussian_filter(known.astype(float), sp)
    Ds = np.where(den > 1e-6, num / np.maximum(den, 1e-6), 0.0)
    cover = np.clip(den / 0.5, 0, 1)
    cover = cover * cover * (3 - 2 * cover)  # fades out away from the paving
    Ds = gaussian_filter(Ds * cover, 1.0)  # last polish: no kink left anywhere
    np.savez_compressed(CACHE, key=(V2 / "out/roads2d.json").stat().st_mtime, gx0=x0, gy0=y0, res=RES, D=Ds.astype(np.float32))
    on = paved & ~gphold
    log(
        f"  height correction {nx} x {ny} at {RES:.0f} m: on the paving off the GP median {np.median(np.abs(Ds[on])):.3f} m, p99 {np.percentile(np.abs(Ds[on]), 99):.3f}, max {np.abs(Ds).max():.3f} m; on the GP max {np.abs(Ds[inGP]).max():.4f} m"
    )
    return CACHE


SMOOTH, SM_SIGMA, SM_RES = V2 / "out/ground_smooth.npz", 6.0, 2.0


def smooth_key():
    return sum(p.stat().st_mtime % 1e6 for p in (V2 / "out/roads2d.json", V2 / "barriers.json", V2 / "bank.json"))


def build_smooth(log=print):
    """the whole ground once more on a 2 m grid, smoothed (sigma SM_SIGMA m): frame.height reads it beside the road. Three
    copies: all of it, and only the points above / below T1's tall wall, so the smoothing never runs across its step."""
    from scipy.ndimage import gaussian_filter
    import frame as FR

    x0, y0 = FR.GC.min(0) - 300
    x1, y1 = FR.GC.max(0) + 300
    nx, ny = int((x1 - x0) / SM_RES) + 1, int((y1 - y0) / SM_RES) + 1
    X, Y = np.meshgrid(x0 + SM_RES * np.arange(nx), y0 + SM_RES * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(4) as ex:
        Z = np.concatenate(list(ex.map(lambda q: FR.height_rough(q)[0], np.array_split(Q, len(Q) // 20000 + 1)))).reshape(ny, nx)
    T, m = FR.tall_side(Q)
    low = ((T > 0) & (m > 0.5)).reshape(ny, nx)
    sg = SM_SIGMA / SM_RES

    def part(w):
        w = w.astype(float)
        d = gaussian_filter(w, sg, mode="nearest")
        a = gaussian_filter(Z, sg, mode="nearest")
        return np.where(d > 1e-3, gaussian_filter(Z * w, sg, mode="nearest") / np.maximum(d, 1e-3), a)

    R = FR._rise()
    b0, b1 = R["lo"] - 12, R["hi"] + 12
    bx, by = np.arange(b0[0], b1[0], 1.0), np.arange(b0[1], b1[1], 1.0)
    G = np.stack(np.meshgrid(bx, by), -1).reshape(-1, 2)
    bank = gaussian_filter(
        FR.height_rough(G)[1].reshape(len(by), len(bx)), 1.5
    )  # T1's bank on its own finer grid: its foot must stay sharp-ish
    np.savez_compressed(
        SMOOTH,
        key=smooth_key(),
        bx=b0[0],
        by=b0[1],
        bank=bank.astype(np.float32),
        x0=x0,
        y0=y0,
        h=SM_RES,
        all=gaussian_filter(Z, sg, mode="nearest").astype(np.float32),
        up=part(~low).astype(np.float32),
        low=part(low).astype(np.float32),
    )
    log(f"  ground smoothed on {nx} x {ny} at {SM_RES:.0f} m")


class RoadHeights:
    """the cached correction, for frame.height: height = frame.height_base + corr"""

    def __init__(self):
        z = np.load(CACHE)
        self.gx0, self.gy0, self.res, self.D = float(z["gx0"]), float(z["gy0"]), float(z["res"]), z["D"].astype(float)
        from scipy.ndimage import spline_filter

        self.Dc = spline_filter(self.D, order=3)

    def corr(self, P):
        from scipy.ndimage import map_coordinates

        P = np.atleast_2d(P)
        return map_coordinates(
            self.Dc, [(P[:, 1] - self.gy0) / self.res, (P[:, 0] - self.gx0) / self.res], order=3, mode="nearest", prefilter=False
        )


if __name__ == "__main__":
    sys.path.insert(0, str(V2))
    import frame as FR

    if CACHE.exists():
        CACHE.unlink()
    FR._RH = None
    build(FR.height_base)
    FR._RH = None
    FR._load_rh()
    build_smooth()
    FR._SM = None
    # scan: every road edge every 0.5 m, height steps / dimples (second difference)
    N = json.loads((V2 / "out/roads2d.json").read_text())
    from shapely import wkt

    worst = []
    for rid, v in N["roads"].items():
        g = FR.mgeom(wkt.loads(v["poly"]))  # metres, as frame.height expects
        for p in getattr(g, "geoms", [g]):
            ring = p.exterior
            L = ring.length
            if L < 5:
                continue
            Q = np.array([ring.interpolate(t).coords[0] for t in np.arange(0, L, 0.5)])
            h = FR.height(Q)
            dd = np.abs(h[2:] - 2 * h[1:-1] + h[:-2])
            j = int(np.argmax(dd))
            worst.append((float(dd[j]), rid, Q[j + 1].round(1).tolist()))
    worst.sort(reverse=True)
    print("edge scan (second difference over 0.5 m, m): worst " + "; ".join(f"{r} {d:.3f} at {q}" for d, r, q in worst[:10]))
