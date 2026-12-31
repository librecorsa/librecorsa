"""Fewer triangles where nobody can tell (every circuit must stay under 30 MB), through meshoptimizer (thin.mjs)."""

import struct, subprocess
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent


def simplify(jobs):
    """jobs: [(V, F, A or None, border, [(max error m, least triangles, attribute weights, locked mask or None), ...])] -> [F2, ...] (indices into the same V)"""
    B = [struct.pack("<I", len(jobs))]
    for V, F, A, border, passes in jobs:
        na = 0 if A is None else A.shape[1]
        B += [struct.pack("<5I", len(V), F.size, na, int(border), len(passes)), np.asarray(V, "<f4").tobytes()]
        if na:
            B.append(np.asarray(A, "<f4").tobytes())
        B.append(np.asarray(F, "<u4").tobytes())
        for err, least, w, lock in passes:
            l_ = np.zeros(len(V), np.uint8) if lock is None else np.asarray(lock).astype(np.uint8)
            B += [
                struct.pack("<fI", err, least),
                np.asarray(w if na else [], "<f4").tobytes(),
                l_.tobytes(),
                b"\0" * ((4 - len(V) % 4) % 4),
            ]
    out = subprocess.run(["node", str(V2 / "thin.mjs")], input=b"".join(B), stdout=subprocess.PIPE, check=True, cwd=V2.parents[2]).stdout
    R, o = [], 0
    for _ in jobs:
        n = struct.unpack_from("<I", out, o)[0]
        R.append(np.frombuffer(out, "<u4", n, o + 4).reshape(-1, 3).astype(np.int64))
        o += 4 + 4 * n
    return R


def compact(F, *arrays):
    """drop the points no triangle uses"""
    u, inv = np.unique(F.reshape(-1), return_inverse=True)
    return (inv.reshape(-1, 3), *[a[u] for a in arrays])


def weld(V, N, UV, F, nd=4):
    """points that are the same in place, normal and picture become one"""
    K = np.c_[np.round(V, nd), np.round(N, 2), np.round(UV, 4)]
    _, i, inv = np.unique(K, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    F = inv[F]
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
    return V[i], N[i], UV[i], F
