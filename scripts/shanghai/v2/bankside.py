"""What stands on the bank east of the back straight and round T13-T16 (from the 2024 track walk, 740-804 s): the white pavilions with their
low hipped roofs with straight eaves over grey shutters, and the dark post-and-rail fence along the crest. Built whole: floor, walls with doors on both long sides, soffit, vents."""

import json
from pathlib import Path
import numpy as np
import frame as FR

PAVILIONS = (
    "156974490",
    "156974502",
    "157875744",
    "157875745",
    "157875749",
    "157875750",
    "157875755",
    "157875758",
    "157875762",
    "157875774",
    "157875779",  # the aerial shows the same white roof on all of them
    "156974481",
    "156974482",
    "156974484",
    "156974486",
    "156974488",
    "156974492",
    "156974495",
    "156974498",
    "156974503",
    "156974504",
)
CREST = ((3900.0, 4445.0, 33.0),)  # lap s from, to, metres left of the track's edge


def pavilion(B, m, q):
    """q: the mapped roof outline, four corners (local): the roof covers it, the walls stand 1.7 m inside"""
    c = q.mean(0)
    u, v = q[1] - q[0], q[2] - q[1]
    if np.linalg.norm(u) < np.linalg.norm(v):
        u, v = v, -u
    a, b = np.linalg.norm(u) / 2 + 0.3, np.linalg.norm(v) / 2 + 0.3
    u, v = u / np.linalg.norm(u), v / np.linalg.norm(v)
    g = min(B.ground(*p) for p in q)
    g1 = max(B.ground(*p) for p in q) + 0.12
    at = lambda x, y: c + u * x + v * y
    rect = lambda x, y: [at(-x, -y), at(x, -y), at(x, y), at(-x, y)]
    m.prism("bconc", rect(a - 0.5, b - 0.5), g - 0.6, g1, tile=5.0)
    wa, wb, zt = a - 1.7, b - 1.7, g1 + 2.75
    m.prism("bpanel", rect(wa, wb), g1, zt, tile=5.0, top=False)
    m.prism("bsteel", rect(wa + 0.02, wb + 0.02), g1, g1 + 0.16, top=False)
    box = lambda key, x0, x1, y0, y1, z0, z1: m.prism(key, [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], z0, z1, tile=3.0, top=True)
    for sg in (
        -1,
        1,
    ):  # (sprint 2024 from the air) each long side: grey roller shutters between white piers, a louvred strip over them; each short side: two doors
        k = max(3, int(round(2 * wa / 3.6)))
        e = np.linspace(-wa, wa, k + 1)
        for x in e:
            box("bplain", max(-wa, x - 0.16), min(wa, x + 0.16), *sorted((sg * (wb - 0.02), sg * (wb + 0.10))), g1, zt)
        for x0, x1 in zip(e[:-1], e[1:]):
            box("bopen_rim", x0 + 0.34, x1 - 0.34, *sorted((sg * (wb - 0.03), sg * (wb + 0.04))), g1 + 0.86, g1 + 2.25)
            box("bbase", x0 + 0.34, x1 - 0.34, *sorted((sg * (wb - 0.03), sg * (wb + 0.03))), g1 + 2.36, g1 + 2.56)
        for y in (-wb * 0.45, wb * 0.45):
            box("bsteel", *sorted((sg * (wa - 0.03), sg * (wa + 0.045))), y - 0.5, y + 0.5, g1, g1 + 2.1)
    # the roof: straight eaves, square corners, a white edge 26 cm high, four faces that rise to a short ridge a metre up
    ze = zt + 0.12
    zr = ze + 0.26
    C = [np.array(p) for p in rect(a, b)]
    ccw = (C[1] - C[0])[0] * (C[2] - C[1])[1] - (C[1] - C[0])[1] * (C[2] - C[1])[0] > 0
    C = C if ccw else C[::-1]
    m.prism("bmembrane_top", C, ze, zr, tile=4.0, top=False)
    m.prism("bmembrane", C, ze - 0.02, ze, tile=4.0, top=False, bottom=True)
    R = [at(-(a - b) * 0.8 - 0.4, 0.0), at((a - b) * 0.8 + 0.4, 0.0)]
    near = lambda p: R[int(np.linalg.norm(p - R[1]) < np.linalg.norm(p - R[0]))]
    for p, q_ in zip(C, C[1:] + C[:1]):
        r0, r1 = near(p), near(q_)
        T = [(*p, zr), (*q_, zr), (*r1, zr + 1.0)] + ([] if np.allclose(r0, r1) else [(*r0, zr + 1.0)])
        T = np.array(T)
        nn = np.cross(T[1] - T[0], T[2] - T[0])
        nn /= np.linalg.norm(nn)
        m.add("bmembrane_top", T, np.repeat(nn[None], len(T), 0), T[:, :2] / 4.0, [[0, 1, 2]] + ([[0, 2, 3]] if len(T) == 4 else []))


def rail(B, m, s0, s1, d):
    """posts every 2.5 m, two rails"""
    import ground as GND

    N = json.loads((Path(__file__).resolve().parent / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    s = np.arange(s0, s1 + 0.1, 2.5)
    I = lambda A: np.interp(s, S, A)
    n = np.c_[I(L[:, 0]), I(L[:, 1])]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    P = B.local(FR.to_m(np.c_[I(C[:, 0]), I(C[:, 1])] + n * (I(W) / 2 + d)[:, None]))
    g = np.array([B.ground(*p) for p in P])
    t = np.gradient(P, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    q = np.c_[-t[:, 1], t[:, 0]]
    for p, tt, qq, z in zip(P, t, q, g):
        m.prism(
            "bbase",
            [p - tt * 0.035 - qq * 0.035, p + tt * 0.035 - qq * 0.035, p + tt * 0.035 + qq * 0.035, p - tt * 0.035 + qq * 0.035],
            z - 0.2,
            z + 1.12,
        )
    for h in (0.56, 1.06):  # a square tube each
        R = np.stack(
            [np.c_[P + q * a, g + h + b] for a, b in ((-0.025, 0.05), (-0.025, 0.0), (0.025, 0.0), (0.025, 0.05), (-0.025, 0.05))], 1
        )
        mid = np.c_[P, g + h + 0.025]
        for i in range(4):
            F = R[:, i : i + 2]
            nn = np.cross(np.gradient(F, axis=0), np.gradient(F, axis=1))
            m.grid("bbase", F, np.zeros((*F.shape[:2], 2)), flip=bool(((F.mean(1) - mid) * nn[:, 0]).sum() < 0))


def foot():
    """the outer edge of the road along the bank outside T5 to T8: points every 2 m, the way towards the bank, metres along, where its drain runs"""
    f = Path(__file__).resolve().parent / "bankfoot.json"
    q = json.loads(f.read_text()).get("T5 to T8") if f.exists() else None
    if not q:
        return None
    P = np.array(q["pts"], float)
    g = np.gradient(P, axis=0)
    g /= np.linalg.norm(g, axis=1, keepdims=True)
    return (
        P,
        np.c_[-g[:, 1], g[:, 0]] * q["side"],
        np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))],
        np.array(q["drain"], bool),
    )


def foot_fence(B, m, off=2.35, every=3.0):
    """the low mesh fence behind the drain at the foot of that bank (sprint 2024 from the air): thin posts, a top bar, chain-link that reads as a dark veil"""
    F = foot()
    if F is None:
        return 0
    P, n, u, on = F
    k = np.flatnonzero(on)
    k = [q for q in np.split(k, np.flatnonzero(np.diff(k) > 4) + 1) if len(q) > 5]
    tot = 0
    k = [
        (w, h, key) for q in k for w, h, key in ((q[u[q] <= 503], 1.32, "bfpost"), (q[u[q] >= 501], 1.95, "bfpostp")) if len(w) > 5
    ]  # from T6 on it is a taller one: thin pale posts, no bar along the top (sprint 2024 from the air, frames 46-62)
    for q, h, key in k:
        t = np.linspace(u[q[0]], u[q[-1]], max(2, int(round((u[q[-1]] - u[q[0]]) / every)) + 1))
        L = P + n * off
        p = B.local(np.stack([np.interp(t, u, L[:, j]) for j in (0, 1)], 1))
        z = np.array([B.ground(*a) for a in p])
        tot += t[-1] - t[0]
        for a, za in zip(p, z):
            m.prism(
                key,
                [a + np.array(c) * (0.024 if h < 1.5 else 0.020) for c in ((-1, -1), (1, -1), (1, 1), (-1, 1))],
                za - 0.25,
                za + h + 0.03,
            )
        W_ = np.stack([np.c_[p, z + 0.03], np.c_[p, z + h]], 1)
        uv = np.zeros((len(p), 2, 2))
        uv[..., 0] = t[:, None]
        uv[:, 1, 1] = h
        getattr(m, "nets", False) and m.grid(
            "bfmesh", W_, uv
        )  # the netting itself goes into the track file (kit_place.site_nets): here it would cast a solid shadow
        if h < 1.5:
            W_ = np.stack([np.c_[p, z + h - 0.02], np.c_[p, z + h + 0.02]], 1)
            m.grid("bfpost", W_, uv * 0)
    return round(tot)


def steps(B, m, a, b, w=2.4):
    """concrete steps up a bank from a to b (true metres): treads of 36 cm set on the slope as it is, two side walls, a rail down the middle; where the ground is level nothing is built"""
    a, b = np.array(a, float), np.array(b, float)
    l = np.linalg.norm(b - a)
    d = (b - a) / l
    u = np.arange(0.0, l + 0.01, 0.36)
    h = FR.height(a + d * u[:, None]) - B.BASE
    rise = np.abs(np.gradient(h, u)) > 0.12
    if rise.sum() < 5:
        return 0
    k0, k1 = np.where(rise)[0][[0, -1]]
    k0, k1 = max(k0 - 2, 0), min(k1 + 3, len(u) - 1)
    up = 1 if h[k1] > h[k0] else -1
    P = B.local(a + d * u[:, None])
    t = P[-1] - P[0]
    t /= np.linalg.norm(t)
    q = np.array([-t[1], t[0]])
    z = np.round(np.maximum(h[k0:k1], h[k0 + 1 : k1 + 1]) / 0.15) * 0.15 + 0.03  # one height a tread, in whole risers
    zz_ = np.r_[h[k0] - 0.2, z] if up > 0 else np.r_[z, h[k1] - 0.2]
    for n_, k in enumerate(range(k0, k1)):  # the tread and the riser below it (the sides are behind the walls)
        l_, r_ = q * w / 2, -q * w / 2
        m._quad("bbstep", (*(P[k] + r_), z[n_]), (*(P[k + 1] + r_), z[n_]), (*(P[k + 1] + l_), z[n_]), (*(P[k] + l_), z[n_]), tile=4.0)
        a_, za, zb = (P[k], zz_[n_], z[n_]) if up > 0 else (P[k + 1], zz_[n_ + 1], z[n_])
        if abs(zb - za) > 0.01:
            s_ = 1 if up > 0 else -1
            m._quad("bbstep", (*(a_ + l_ * s_), za), (*(a_ + r_ * s_), za), (*(a_ + r_ * s_), zb), (*(a_ + l_ * s_), zb), tile=4.0)
    for s in (-1, 1):  # the side walls, 18 cm thick, a hand over the treads
        o, i_ = P[k0 : k1 + 1] + q * s * (w / 2 + 0.18), P[k0 : k1 + 1] + q * s * w / 2
        zt = np.interp(u[k0 : k1 + 1], u[k0:k1] + 0.18, z) + 0.22
        zb = h[k0 : k1 + 1] - 0.4
        n = len(o)
        uv = np.zeros((n, 2, 2))
        uv[..., 0] = u[k0 : k1 + 1, None] / 4
        for A, za, C, zc, nn in ((o, zb, o, zt, q * s), (i_, zb, i_, zt, -q * s)):
            G = np.stack([np.c_[A, za], np.c_[C, zc]], 1)
            uv[:, 1, 1] = -(zc - za) / 4
            c = np.cross(np.gradient(G, axis=0), np.gradient(G, axis=1))[..., :2] @ nn
            m.grid("bbstep", G, uv.copy(), flip=bool(c.sum() < 0))
        G = np.stack([np.c_[i_, zt], np.c_[o, zt]], 1)
        m.grid("bbstep", G, uv.copy() * 0.2, flip=bool(np.cross(np.gradient(G, axis=0), np.gradient(G, axis=1))[..., 2].sum() < 0))
        for e in (0, -1):
            f = -t if e == 0 else t
            r = [(*i_[e], zb[e]), (*o[e], zb[e]), (*o[e], zt[e]), (*i_[e], zt[e])]
            r = r if np.cross(np.subtract(r[1], r[0]), np.subtract(r[3], r[0]))[:2] @ f > 0 else [r[1], r[0], r[3], r[2]]
            m._quad("bbstep", *r, tile=4.0)
    pk = np.arange(k0, k1, 5)
    zz = np.interp(u[pk], u[k0:k1] + 0.18, z)
    for p, zp in zip(P[pk], zz):
        m.prism(
            "bfpost",
            [p - t * 0.025 - q * 0.025, p + t * 0.025 - q * 0.025, p + t * 0.025 + q * 0.025, p - t * 0.025 + q * 0.025],
            zp - 0.1,
            zp + 0.95,
        )
    for (p0, z0), (p1, z1) in zip(zip(P[pk], zz), zip(P[pk][1:], zz[1:])):
        for hh in (0.5, 0.95):
            for s in (-1, 1):
                r = [
                    (*(p0 + q * s * 0.025), z0 + hh - 0.05),
                    (*(p1 + q * s * 0.025), z1 + hh - 0.05),
                    (*(p1 + q * s * 0.025), z1 + hh),
                    (*(p0 + q * s * 0.025), z0 + hh),
                ]
                m._quad("bfpost", *(r if s < 0 else [r[1], r[0], r[3], r[2]]))
            m._quad(
                "bfpost",
                (*(p0 - q * 0.025), z0 + hh),
                (*(p1 - q * 0.025), z1 + hh),
                (*(p1 + q * 0.025), z1 + hh),
                (*(p0 + q * 0.025), z0 + hh),
            )
    return k1 - k0


def build(B, m):
    for i in PAVILIONS:
        pavilion(B, m, B.way(i)[:-1])
    for r in CREST:
        rail(B, m, *r)
    print("  fence at the foot of the bank T5-T8:", foot_fence(B, m), "m")
    f = Path(__file__).resolve().parent / "stairs.json"
    print("  steps up the banks:", [steps(B, m, *s) for s in (json.loads(f.read_text()) if f.exists() else [])])
