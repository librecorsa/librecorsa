"""build_blender_track.py as it is, with its two slowest helpers quicker: the vertical-ray lookup (the same test, each triangle's numbers worked
out once instead of at every call) and the texture conversion (a picture converted in an earlier build is taken from memo.py's store)."""

import runpy
import sys
from pathlib import Path

import numpy as np

V2 = Path(__file__).resolve().parent
TR = V2.parents[1] / "tracks"
sys.path[:0] = [str(TR), str(V2)]
import memo  # noqa: E402
import surface  # noqa: E402


def _prepare(s):
    t = s.t[s.ids_sorted]
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    ox, oz = a[:, 0], a[:, 2]
    v0x, v0z, v1x, v1z = c[:, 0] - ox, c[:, 2] - oz, b[:, 0] - ox, b[:, 2] - oz
    d00, d01, d11 = v0x * v0x + v0z * v0z, v0x * v1x + v0z * v1z, v1x * v1x + v1z * v1z
    den = d00 * d11 - d01 * d01
    good = np.abs(den) > 1e-12
    den = np.where(good, den, 1.0)
    # u = ux dx + uz dz, v = vx dx + vz dz with (dx, dz) from the triangle's first point, here from its cell's corner
    ux, uz = (d11 * v0x - d01 * v1x) / den, (d11 * v0z - d01 * v1z) / den
    vx, vz = (d00 * v1x - d01 * v0x) / den, (d00 * v1z - d01 * v0z) / den
    cx, cz = s.lo[0] + (s.cells_sorted % s.nx) * s.cell, s.lo[1] + (s.cells_sorted // s.nx) * s.cell
    px, pz = cx - ox, cz - oz
    u0, v0 = ux * px + uz * pz, vx * px + vz * pz
    u0 = np.where(good, u0, -9.0)
    s._uvw = np.stack(
        [np.c_[ux, vx, -ux - vx], np.c_[uz, vz, -uz - vz], np.c_[u0, v0, 1.0 - u0 - v0]], -1
    )  # (n, u / v / rest, dx / dz / 1)
    s._y = a[:, 1]
    s._yu, s._yv = c[:, 1] - a[:, 1], b[:, 1] - a[:, 1]
    k, i = np.unique(s.cells_sorted, return_index=True)
    s._at = dict(zip(k.tolist(), zip(i.tolist(), np.r_[i[1:], len(s.cells_sorted)].tolist())))


def hits(s, x, z):
    if not hasattr(s, "_at"):
        _prepare(s)
    x, z = float(x), float(z)
    cx, cz = int((x - s.lo[0]) / s.cell), int((z - s.lo[1]) / s.cell)
    if cx < 0 or cz < 0 or cx >= s.nx or cz >= s.nz:
        return []
    r = s._at.get(cz * s.nx + cx)
    if r is None:
        return []
    a, b = r
    w = s._uvw[a:b] @ np.array([x - (s.lo[0] + cx * s.cell), z - (s.lo[1] + cz * s.cell), 1.0])
    k = np.flatnonzero(w.min(1) >= -1e-6)
    out = []
    for i in k.tolist():
        j = a + i
        t = int(s.ids_sorted[j])
        out.append((float(s._y[j] + w[i, 0] * s._yu[j] + w[i, 1] * s._yv[j]), int(s.mat[t]), s.col[t]))
    return out


surface.TriSoup.hits = hits
import glbwrite  # noqa: E402

_webp = glbwrite._encode_webp
glbwrite._encode_webp = lambda raw, mime: memo.memo(
    "webp", (bytes(raw), str(mime), Path(glbwrite.__file__), glbwrite.MAX_TEX), lambda: _webp(raw, mime)
)

if __name__ == "__main__":
    S = str(TR / "build_blender_track.py")
    sys.argv[0] = S
    runpy.run_path(S, run_name="__main__")
