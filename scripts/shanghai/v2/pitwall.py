"""The pit walkway behind the pit wall: a low concrete platform with the teams' stands.

Plan (satellite picture): asphalt strip 1.5 m, wall 0.5 m, platform ~2.4 m, then the fast lane's shoulder. The stands are our own
plain design: a dark cabin frame with a desk, two rows of screens facing the seats, a roof with a coloured edge. Used by kit_place.emit."""

import json
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
UP = np.array([0.0, 1.0, 0.0])
D0, D1, H = 2.25, 4.65, 0.30  # the platform: from / to (m out from the track edge), height
WALL = np.array([(8, 2.35), (17, 2.28), (60, 2.25), (340, 2.25)])  # the pit wall's line (pole lap): the platform starts at its back
off = lambda s: float(np.interp(s if s < 3000 else s - 5446.3, WALL[:, 0], WALL[:, 1])) + 0.32
STANDS = [
    28.0 + 26.0 * k + (6.4 if k == 7 else 0.0) for k in range(11)
]  # lap s of the eleven stands; the eighth stands clear of the start gantry's leg
TRIM = ["pit_green", "pit_white", "pit_grey"]


def _pt(C, S, L, W, s, d):
    import frame as FR

    i = int(np.argmin(np.abs(S - s % S[-1])))
    m = FR.to_m((C[i] - L[i] * (W[i] / 2 + d))[None])[0]
    return np.array([m[0], float(FR.height(m[None])[0]), -m[1]])


def emit(acc):
    import ground as GND
    from marshal_posts import _box

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    L = L / np.linalg.norm(L, axis=1, keepdims=True)
    W = np.array(N["roads"]["GP"]["width"], float)
    P = lambda s, d: _pt(C, S, L, W, s, d)
    ss = list(np.arange(12.0, 340.0, 8.0)) + [341.2]
    lo = [P(s, off(s)) for s in ss]
    hi = [P(s, max(D1, off(s) + 2.1)) for s in ss]
    u = 0.0
    for k in range(len(ss) - 1):  # top and lane-side face, one strip that follows the ground
        a, b, c, d = lo[k], lo[k + 1], hi[k + 1], hi[k]
        l = float(np.linalg.norm(b - a))
        t = [q + UP * H for q in (a, b, c, d)]

        def quad(key, q, n, uv):
            F = np.array([[0, 1, 2], [0, 2, 3]])
            V = np.array(q)
            if np.cross(V[1] - V[0], V[2] - V[0]) @ n < 0:
                F = F[:, [0, 2, 1]]
            acc.add(key, V, np.array([n] * 4), np.array(uv, float), F)

        out = c - b
        out[1] = 0
        out /= np.linalg.norm(out)
        quad("marshal_pit_deck", t, UP, [(u, 0), (u + l, 0), (u + l, D1 - D0), (u, D1 - D0)])
        quad("marshal_pit_deck", [d - UP * 0.2, c - UP * 0.2, t[2], t[3]], out, [(u, 0), (u + l, 0), (u + l, H + 0.2), (u, H + 0.2)])
        u += l
        if k in (0, len(ss) - 2):  # the two ends
            e0, e1, n = (a, d, a - b) if k == 0 else (b, c, b - a)
            n = n / np.linalg.norm(n)
            quad("marshal_pit_deck", [e0 - UP * 0.2, e1 - UP * 0.2, e1 + UP * H, e0 + UP * H], n, [(0, 0), (2.4, 0), (2.4, 0.5), (0, 0.5)])
    for k, s in enumerate(STANDS):
        c = P(s, off(s) + 1.12) + UP * H
        f = P(s, 1.0) - P(s, 5.0)
        f[1] = 0
        f /= np.linalg.norm(f)
        r = np.cross(UP, f)
        tr = f"marshal_{TRIM[k % 3]}"  # f: towards the track
        w = 5.4
        B = lambda key, x, y, z, bw, bd, bh: _box(acc, key, c + r * x + f * y + UP * z, f, r, bw, bd, bh)
        for x in (-w / 2, w / 2):
            B("marshal_pit_body", x, 0.12, 0.0, 0.09, 1.55, 2.85)  # end panels
        B("marshal_pit_body", 0, 0.05, 2.85, w + 0.5, 2.05, 0.14)
        B(tr, 0, 0.05, 2.99, w + 0.5, 2.05, 0.05)  # roof, coloured top
        B(tr, 0, -0.985, 2.80, w + 0.5, 0.035, 0.24)  # coloured edge towards the lane
        B("marshal_pit_body", 0, 0.62, 0.0, w - 0.1, 0.10, 1.0)
        B("marshal_pit_body", 0, 0.42, 0.98, w - 0.1, 0.55, 0.05)  # desk front and top
        for j in range(5):
            x = (j - 2) * 1.0
            B("marshal_pit_screen", x, 0.60, 1.10, 0.62, 0.05, 0.36)
            B("marshal_pit_screen", x, 0.60, 1.72, 0.80, 0.05, 0.42)
            B("marshal_pit_body", x, -0.25, 0.0, 0.07, 0.07, 0.62)
            B("marshal_pit_body", x, -0.25, 0.62, 0.36, 0.36, 0.07)  # stools
        B("marshal_pit_body", 0, 0.68, 1.62, w - 0.1, 0.05, 0.06)
        B("marshal_pit_body", 0, 0.76, 2.25, w - 0.1, 0.05, 0.60)
