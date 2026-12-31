"""Racing lines, smoothed where a car can't follow the planner's: line_fixes.json names stretches [from m, to m, least distance of the
car's middle from the road's edges m] per layout and line. The planner (scripts/ai/optimize-lines.ts) tests its lines on the physics
before V4; V4's driver runs wide where a line swings to the edge at speed. A stretch becomes the line of least curvature, and least
change of it, between the planner's line on both sides; with "pull" as a fourth value it is the planner's own line, moved in from
the edge no more than it needs, the move eased in and out.   python3 v2/line_fixes.py ID OUT.f1.json OUT.gt3.json
writes one offset per track sample (m, + right) for `optimize-lines.ts --seed`; no file for a line without a stretch."""

import json
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares

V2 = Path(__file__).resolve().parent
DS = 5.0  # m between the points of a stretch
CHANGE = 12.0  # m: how much a change of curvature weighs against curvature itself


def smooth(S, L, off, a, b, edge, how=""):
    s0 = np.array([x["s"] for x in S])
    around = lambda v: np.interp(np.arange(a - 2 * DS, b + 2.5 * DS, DS) % L, np.r_[s0, L], np.r_[v, v[0]])
    P = np.stack([around(np.array([x["p"][k] for x in S])) for k in (0, 2)], 1)
    T = np.stack([around(np.array([x["t"][k] for x in S])) for k in (0, 2)], 1)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    R = np.stack([-T[:, 1], T[:, 0]], 1)  # to the right
    n0, room = around(off), around(np.array([x["w"] / 2 for x in S])) - edge
    hold = np.zeros(len(n0), bool)
    hold[:3] = hold[-3:] = True  # both ends keep the planner's place and direction
    free = ~hold

    start = n0.copy()

    def cost(v):
        n = n0.copy()
        n[free] = v
        if how == "pull":
            move = n - start
            return np.r_[0.05 * move, 4 * np.diff(move, 2)]
        q = P + n[:, None] * R
        d1, d2 = np.diff(q, axis=0)[:-1], np.diff(q, axis=0)[1:]
        l1, l2 = np.linalg.norm(d1, axis=1), np.linalg.norm(d2, axis=1)
        k = 2 * (d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]) / (l1 * l2 * (l1 + l2))
        return np.r_[k, CHANGE * np.diff(k) / DS] * 100

    r = room[free]
    res = least_squares(cost, np.clip(n0[free], -r + 1e-3, r - 1e-3), bounds=(-r, r))
    n0[free] = res.x
    grid = np.arange(a - 2 * DS, b + 2.5 * DS, DS)
    out = off.copy()
    for i, s in enumerate(s0):
        for t in (s - L, s, s + L):
            if a <= t <= b:
                out[i] = np.interp(t, grid, n0)
    return out


def fixed(D, ID, line):
    """the layout's line with its stretches smoothed, or None"""
    S, L = D["samples"], D["metadata"]["lengthMeters"]
    todo = json.loads((V2 / "line_fixes.json").read_text()).get(ID, {}).get(line, [])
    off = np.array([x["ro"] if line == "f1" else x.get("roGt3", x["ro"]) for x in S], float)
    for stretch in todo:
        off = smooth(S, L, off, *stretch)
    return off if todo else None


if __name__ == "__main__":
    ID = sys.argv[1]
    D = json.loads((V2.parents[2] / f"public/tracks/{ID}/track_data.json").read_text())
    for line, out in zip(("f1", "gt3"), sys.argv[2:4]):
        v = fixed(D, ID, line)
        Path(out).unlink(missing_ok=True)
        if v is not None:
            Path(out).write_text(json.dumps([round(float(x), 3) for x in v]))
            print(f"racing line ({line}): smoothed on {ID}")
