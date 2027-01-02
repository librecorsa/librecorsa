"""The raised red humps ("sausages") behind the inside kerbs at T10, T11 and T16 (pf_040-041, pg_010-011, ph_057-058; T2 and
T6 only have flat red aprons there). Each follows its painted red band in ground.json: from the kerb's back edge out to the band's
own outer edge, steep towards the track, rounded over, running out gently to the green behind it."""

import json
import numpy as np
import shapely
from pathlib import Path
from scipy.ndimage import gaussian_filter1d

V2 = Path(__file__).resolve().parent
HUMPS = {"T10_in_red": 0.085, "T11_in_red": 0.060, "T16_in_red": 0.080}  # height of the crown over the ground (m)
#            across: 0 = the kerb's back edge, 1 = the green; share of the height (the edges sit just under the ground)
PROFILE = np.array(
    [
        (0.0, -0.15),
        (0.05, 0.14),
        (0.12, 0.42),
        (0.21, 0.71),
        (0.32, 0.92),
        (0.44, 1.0),
        (0.57, 0.94),
        (0.70, 0.75),
        (0.84, 0.43),
        (0.94, 0.14),
        (1.0, -0.12),
    ]
)
UNDER = 0.05  # it starts this far over the kerb's back edge (m)
BEHIND = {
    "T16_in_red": ("K32", 1.6, 2.4, 0.88)
}  # a hump that lies right against a kerb's back: the kerb, where it starts and stops (m from the kerb's two ends), how wide it is
END = 1.1  # its ends round down over this length (m)


def behind(outer, a, b, wide):
    """(inner, outer) edge of a hump along a kerb's back edge `outer` (n, 2), on the side away from the track: narrow at its first metres, full width round the corner"""
    P = np.asarray(outer, float)
    m = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    u = np.arange(a, m[-1] - b + 1e-6, 0.2)
    Q = gaussian_filter1d(np.stack([np.interp(u, m, P[:, j]) for j in (0, 1)], 1), 4.0, axis=0, mode="nearest")
    t = np.gradient(Q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    n = np.c_[-t[:, 1], t[:, 0]]
    c = P[[0, len(P) // 2, -1]]
    n *= np.sign((c[[0, 2]].mean(0) - c[1]) @ n[len(n) // 2])
    x = np.clip((u - a) / 4.0, 0, 1)
    w = wide * (0.42 + 0.58 * x * x * (3 - 2 * x))
    w = np.minimum(w, wide * (0.55 + 0.45 * np.clip((u[-1] - u) / 1.5, 0, 1)))
    return Q - n * UNDER, Q + n * w[:, None]


def build(N, kerbs, roads):
    """[(band id, inner (n, 2), outer (n, 2), height (n,), metres along (n,))] in the working frame; kerbs = kerbs3d.build's list,
    roads = the paving of the other roads (never a hump there)"""
    import ground as G

    C, S, L = G._frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    out = []
    kp = shapely.union_all([shapely.Polygon(np.r_[a, b[::-1]]).buffer(0) for _, a, b, *_ in kerbs])
    for b in json.loads((V2 / "ground.json").read_text())["edge_bands"]:
        if b["id"] not in HUMPS:
            continue
        sg = 1.0 if b["side"] == "left" else -1.0
        ss = np.arange(b["s0"], b["s1"] + 1e-6, 0.2)
        c = np.stack([np.interp(ss, S, C[:, j]) for j in (0, 1)], 1)
        n = np.stack([np.interp(ss, S, L[:, j]) for j in (0, 1)], 1)
        n *= sg / np.linalg.norm(n, axis=1, keepdims=True)
        hw = np.interp(ss, S, W) / 2
        d1 = np.interp(ss, *np.array(b["d1"], float).T)
        q = np.arange(0.0, 3.0, 0.02)
        P = c[:, None] + n[:, None] * (hw[:, None] + q)[..., None]
        ink = shapely.contains_xy(kp, P[..., 0], P[..., 1])
        d0 = np.where(ink.any(1), q[ink.shape[1] - 1 - ink[:, ::-1].argmax(1)], 0.0)
        d0, d1 = gaussian_filter1d(d0, 3.0, mode="nearest") - UNDER, gaussian_filter1d(d1, 3.0, mode="nearest")
        w = d1 - d0
        O = c + n * (hw + d1)[:, None]
        ok = (w > 0.22) & ink.any(1) & ~shapely.contains_xy(roads, O[:, 0], O[:, 1])
        i = np.flatnonzero(ok)
        if len(i) < 12:
            print(f"  hump {b['id']}: no room")
            continue
        i = max(np.split(i, np.flatnonzero(np.diff(i) > 1) + 1), key=len)
        I, O, w = (c + n * (hw + d0)[:, None])[i], O[i], w[i]
        m = np.r_[0, np.cumsum(np.linalg.norm(np.diff((I + O) / 2, axis=0), axis=1))]
        e = np.clip(np.minimum(m, m[-1] - m) / END, 0, 1)
        h = HUMPS[b["id"]] * np.sqrt(1 - (1 - e) ** 2) * np.clip(w / 0.5, 0, 1)
        out.append((b["id"], I, O, h, m))
        print(
            f"  hump {b['id']}: s {ss[i[0]]:.1f}-{ss[i[-1]]:.1f}, {m[-1]:.1f} m long, {w.min():.2f}-{w.max():.2f} m wide (median {np.median(w):.2f})"
        )
    for i_, (kid, a, b, wide) in BEHIND.items():
        o = [k[2] for k in kerbs if k[0].split(".")[0] == kid]
        if not o:
            print(f"  hump {i_}: no kerb {kid}")
            continue
        I, O = behind(o[0], a, b, wide)
        m = np.r_[0, np.cumsum(np.linalg.norm(np.diff((I + O) / 2, axis=0), axis=1))]
        e = np.clip(np.minimum(m, m[-1] - m) / END, 0, 1)
        out.append((i_, I, O, HUMPS[i_] * np.sqrt(1 - (1 - e) ** 2), m))
        print(f"  hump {i_}: behind {kid}, {m[-1]:.1f} m long")
    return out


def mesh(I, O, h, m, to_m, height):
    """V, F, normals (glTF) of one hump: `to_m` working frame -> metres, `height` the ground's height there"""
    f, z = PROFILE.T
    nx = len(f)
    P = to_m((I[:, None] + (O - I)[:, None] * f[:, None]).reshape(-1, 2))
    g = height(P)
    lift = (h[:, None] * z - 0.012 * (h[:, None] < 0.02)).reshape(-1)
    V = np.c_[P[:, 0], g + lift, -P[:, 1]]
    a = (np.arange(len(I) - 1)[:, None] * nx + np.arange(nx - 1)).reshape(-1)
    F = np.r_[np.c_[a, a + nx, a + 1], np.c_[a + 1, a + nx, a + nx + 1]]
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    bad = fn[:, 1] < 0
    F[bad] = F[bad][:, [0, 2, 1]]
    fn[bad] *= -1
    nr = np.zeros_like(V)
    [np.add.at(nr, F[:, k], fn) for k in range(3)]
    nr /= np.linalg.norm(nr, axis=1, keepdims=True) + 1e-12
    return V, F, nr
