"""The stands and umbrellas round the last hairpin, and the covered stands at Turns 11 to 13, whole from every side.

T14's and T15's stands: a grey concrete wall, two tiers of orange, yellow, cream and dark red seats with a walkway between them, a raked slab on
columns behind; T14's begins open, its slab reaching out over the grass bank. T11 to T13: no seats to be seen, a red cover over each stand from end
to end with the city's name in white, long outside stairs at every end, stair towers in lattice scaffolding at the gap.
Shapes and colours: the 2024 track walk (560-640 s and 828-956 s). Drawn straight (u along the front, v to the back, z up), then set along the front line.
"""

import numpy as np
from PIL import Image
import mainstraight as MS, standback as SB, t1stands as T1S

T1S.SEAT.update({"c": (220, 208, 180), "a": (222, 164, 54), "n": (206, 98, 46), "x": (142, 40, 40)})
T1S.MIX.update({"ha": "cccacccaccn", "hb": "aacaanaacna", "hc": "nnannaxnnxa", "hd": "xxnxxnxxrna"})
cross2 = lambda a, b: a[0] * b[1] - a[1] * b[0]


def set_line(front, back, step, n=None):
    """the two lines in even steps, turned so that the back is on the left of the walk"""
    F, K = np.asarray(front, float), np.asarray(back, float)
    if cross2(F[-1] - F[0], K.mean(0) - F.mean(0)) < 0:
        F = F[::-1]
    if np.linalg.norm(K[0] - F[0]) > np.linalg.norm(K[-1] - F[0]):
        K = K[::-1]

    def even(P, k):
        l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
        q = np.linspace(0, l[-1], k + 1)
        return np.stack([np.interp(q, l, P[:, j]) for j in (0, 1)], 1)

    n = n or max(2, int(round(np.linalg.norm(np.diff(F, axis=0), axis=1).sum() / step)))
    return even(F, n), even(K, n)


def mix(seed, bays=None):
    """loose fields that drift along the stand and lean from row to row: pale to the left of a field, dark red to its right (888 s); bays: from one stair to the next each tier has its own leaning towards pale or dark (T15, 912 s): (lower, upper) per 13 m"""
    p = np.random.default_rng(seed).uniform(0, 6.28, 4)

    def f(u, k):
        s = (
            np.sin(u / 17.0 - k * 0.085 + p[0])
            + 0.55 * np.sin(u / 7.3 + k * 0.21 + p[1])
            + 0.35 * np.sin(u / 41.0 + p[2])
            + 0.25 * np.sin(k * 1.9 + u * 0.7 + p[3])
        )
        s = s if bays is None else 0.45 * s + bays[int(u // 13.0) % len(bays)][int(k >= 13)]
        return "ha" if s > 0.38 else "hb" if s > -0.12 else "hc" if s > -0.80 else "hd"

    return f


def stand(
    m,
    ground,
    front,
    back,
    zf,
    zb,
    seed,
    open_start=0.0,
    open_end=0.0,
    niches=False,
    landing=None,
    way=0,
    way_len=4.4,
    bays=None,
    pale=False,
    poles=None,
):
    """zf, zb: the wall's and the last row's height over the ground; open_start: so many metres at the start without a wall below (the bank runs in under the slab); open_end: the same at the far end; zb is measured from the straight's level (0), not from the ground; landing: {v: where the bank's crest walk arrives (metres back from the front), e: how far the platform reaches out, far: at the other end than the start}; way: this end's wall (1 the far one, -1 the first) is open at the middle walkway, for the path on the bank there; pale: the cream wall with the rail's dark posts bolted to its face (T14, race lap 1 of 2024 from the air); poles: (first, step) loudspeaker poles standing off that wall"""
    landing = dict(landing) if landing else None
    LS = (1 if landing.get("far") else -1) if landing else 0
    F, K = set_line(front, back, 6.35)
    b = T1S.Bend(m, F, K)
    g = MS.G(b)
    L = b.L
    U = L[-1]
    D = b.depth
    n = len(L) - 1
    pairs = list(zip(L[:-1], L[1:]))
    gz = lambda u, v: float(ground(*b.xy(u, v)[0]))
    g0 = float(np.median([gz(u, -0.5) for u in L]))
    DV = 0.85
    N1 = 13
    W1 = 1.25
    V2 = N1 * DV + W1
    N2 = int((D - 0.9 - V2) / DV)
    Z0 = g0 + zf
    dz = (zb - Z0 - 1.0) / (N1 + N2 - 1)
    Z1 = Z0 + (N1 - 1) * dz
    Z2 = Z1 + 1.0 + dz
    ZT = Z2 + (N2 - 1) * dz
    VT = V2 + N2 * DV
    VB = VT + 0.95
    f = mix(seed, bays)
    fl = lambda key, v0, v1, z0, z1, out, s=pairs, **q: [
        g.quad(key, [(a, v0, z0), (c, v0, z0), (c, v1, z1), (a, v1, z1)], out, **q) for a, c in s
    ]
    T1S.rows(g, L, 0.0, Z0, N1, DV, dz, f, aisle=2, foot=False)
    T1S.rows(g, L, V2, Z2, N2, DV, dz, lambda u, k: f(u, k + N1), aisle=2, foot=False)
    # the front: a coping with small brackets and a dark railing, the grey wall under it in bays (T15's side: with recesses)
    low = [(a, c) for a, c in pairs if a >= open_start - 0.1 and c <= U - open_end + 0.1]
    fl("bhcop", -0.18, -0.18, Z0 - 0.42, Z0 + 0.22, (0, -1, 0))
    fl("bhcop", -0.18, 0.0, Z0 + 0.22, Z0 + 0.22, (0, 0, 1))
    fl("bhcop", 0.0, 0.0, Z0, Z0 + 0.22, (0, 1, 0))
    fl("bunder", -0.18, 0.35, Z0 - 0.42, Z0 - 0.42, (0, 0, -1))
    for a, c in pairs:
        g.rail("brailk", (a, c), -0.10, Z0 + 0.22, 0.95, 2.1, (0.32, 0.64))
        [
            g.box("brailk", u - 0.045, u + 0.045, -0.27, -0.17, Z0 - 0.52, Z0 + 0.24, bottom=True)
            if pale
            else g.box("bhcop", u - 0.07, u + 0.07, -0.30, -0.17, Z0 - 0.40, Z0 - 0.12, bottom=True, skip=("y1",))
            for u in np.arange(a + 0.8, c, 1.6)
        ]
    for a, c in low:
        gr = min(gz(a, 0), gz(c, 0)) - 0.7
        zt = Z0 - 0.40
        h = zt - gr
        uv = lambda p, q, z0, z1: [
            (p / 6.35, (zt - z0) / 3.4),
            (q / 6.35, (zt - z0) / 3.4),
            (q / 6.35, (zt - z1) / 3.4),
            (p / 6.35, (zt - z1) / 3.4),
        ]
        if not niches:
            g.quad("bhwallp" if pale else "bhwall", [(a, 0, gr), (c, 0, gr), (c, 0, zt), (a, 0, zt)], (0, -1, 0), uv=uv(a, c, gr, zt))
        else:
            k_ = np.random.default_rng(int(a * 10) + seed).random(3)
            p, q = a + 0.35 + 1.1 * k_[0], c - 0.35 - 1.1 * k_[1]
            z0, z1 = max(gr + 0.72, zt - 2.3), zt - 0.62 - 0.25 * k_[2]
            for r in ((a, p, gr, zt), (q, c, gr, zt), (p, q, z1, zt), (p, q, gr, z0)):
                g.quad("bhwall", [(r[0], 0, r[2]), (r[1], 0, r[2]), (r[1], 0, r[3]), (r[0], 0, r[3])], (0, -1, 0), uv=uv(*r))
            g.quad("bhnich", [(p, 0.42, z0), (q, 0.42, z0), (q, 0.42, z1), (p, 0.42, z1)], (0, -1, 0))
            [g.box("bhrail", u - 0.02, u + 0.02, 0.10, 0.13, z0, z1, top=False, bottom=False) for u in np.arange(p + 0.2, q, 0.42)] if k_[
                2
            ] > 0.45 else None
            g.quad("bhcop", [(p, 0, z0), (q, 0, z0), (q, 0.42, z0), (p, 0.42, z0)], (0, 0, 1))
            g.quad("bhnich", [(p, 0, z1), (q, 0, z1), (q, 0.42, z1), (p, 0.42, z1)], (0, 0, -1))
            [g.quad("bhnich", [(x, 0, z0), (x, 0.42, z0), (x, 0.42, z1), (x, 0, z1)], (o, 0, 0)) for x, o in ((p, 1), (q, -1))]
        g.quad("bunder", [(a, 0.5, gr), (c, 0.5, gr), (c, 0.5, zt), (a, 0.5, zt)], (0, 1, 0))
    if poles:  # grey poles held off the wall by two arms, two loudspeakers for the seats and a small camera for the road at the top
        for u in np.arange(poles[0], U - 1.0, poles[1]):
            z = gz(u, -0.5)
            g.tube("bcol", (u, -0.42, z + 1.55), (u, -0.42, z + 6.0), 0.055, 8)
            [g.box("btruss", u - 0.04, u + 0.04, -0.42, 0.0, z + h, z + h + 0.07, bottom=True) for h in (1.75, 2.75)]
            [g.box("bblk", u + s * 0.34 - 0.20, u + s * 0.34 + 0.20, -0.56, -0.22, z + 5.45, z + 6.05, bottom=True) for s in (-1, 1)]
            g.box("btruss", u - 0.50, u + 0.50, -0.44, -0.36, z + 5.62, z + 5.70, bottom=True)
            g.box("bhcop", u - 0.08, u + 0.08, -0.86, -0.50, z + 4.55, z + 4.72, bottom=True)
    # the walkway between the tiers, the upper tier's front wall with a double rail; the walkway behind the last row with a parapet
    VA = N1 * DV
    fl("bconc", VA, V2, Z1, Z1, (0, 0, 1))
    fl("bconc", V2, V2, Z1, Z2 + 0.12, (0, -1, 0))
    fl("bhcop", V2, V2 + 0.12, Z2 + 0.12, Z2 + 0.12, (0, 0, 1))
    fl("bconc", VT, VB, ZT, ZT, (0, 0, 1))
    fl("bconc", VB, VB, ZT, ZT + 0.75, (0, -1, 0))
    fl("bhcop", VB, VB + 0.2, ZT + 0.75, ZT + 0.75, (0, 0, 1))
    fl("bconc", VB + 0.2, VB + 0.2, ZT - 1.0, ZT + 0.75, (0, 1, 0), tile=6.0)
    for a, c in pairs:
        g.rail("brailk", (a, c), V2 + 0.06, Z2 + 0.12, 0.95, 2.1, (0.48,))
        g.rail("brailk", (a, c), VB + 0.1, ZT + 0.75, 0.62, 2.1, (0.31,))
    # the raked underside, beams and columns at every stair, a solid wall with doors halfway back
    V0 = 0.5
    und = lambda v: Z0 - 0.42 + max(0.0, v - V0) * (ZT - 1.0 - (Z0 - 0.42)) / (VB + 0.2 - V0)
    fl("bunder", V0, VB + 0.2, und(V0), und(VB + 0.2), (0, 0.4, -1))
    VW = 12.4
    for a, c in low:
        gb = min(gz(a, VW), gz(c, VW)) - 0.8
        h = und(VW) - gb
        g.quad(
            "bbackb",
            [(a, VW, gb), (c, VW, gb), (c, VW, und(VW)), (a, VW, und(VW))],
            (0, 1, 0),
            uv=[(a / 11.5, h / 12), (c / 11.5, h / 12), (c / 11.5, 0), (a / 11.5, 0)],
        )
        g.quad("bunder", [(a, VW - 0.3, gb), (c, VW - 0.3, gb), (c, VW - 0.3, und(VW)), (a, VW - 0.3, und(VW))], (0, -1, 0))
    for i, u in enumerate(L):
        if i % 2 and i != n:
            continue
        w = float(np.clip(u, 0.6, U - 0.6))
        free = u < open_start - 0.1 or u > U - open_end + 0.1
        for v, r in ((VW + 0.35, 0.40), (VB - 2.4, 0.46)) + (((4.2, 0.42),) if free else ()):
            g.tube("bcol", (w, v, gz(w, v) - 0.9), (w, v, und(v) - 0.05), r, 12)
        va = 1.0 if free else VW
        q = [(va, und(va) - 0.62), (VB, und(VB) - 0.62), (VB, und(VB) + 0.1), (va, und(va) + 0.1)]
        [g.endcap("bconc", w + s * 0.28, s, q) for s in (-1, 1)]
        g.quad("bconc", [(w - 0.28, *q[0]), (w + 0.28, *q[0]), (w + 0.28, *q[1]), (w - 0.28, *q[1])], (0, 0.4, -1))
        g.quad("bconc", [(w - 0.28, *q[1]), (w + 0.28, *q[1]), (w + 0.28, *q[2]), (w - 0.28, *q[2])], (0, 1, 0))
        free and g.quad("bconc", [(w - 0.28, *q[0]), (w + 0.28, *q[0]), (w + 0.28, *q[3]), (w - 0.28, *q[3])], (0, -1, 0))
    for u, o in ([(low[0][0], -1)] if open_start else []) + (
        [(low[-1][1], 1)] if open_end else []
    ):  # where the wall begins: a cross wall closes the space behind it
        gr = min(gz(u, v) for v in (0, 4, 8, VW)) - 0.8
        g.endcap("bhcop", u, o, [(0, gr), (VW, gr), (VW, und(VW) + 0.05), (V0, und(V0) + 0.05), (0, Z0 - 0.42)])
    # the two ends: a low side wall that climbs with the rows, a railing on it; under it a solid wall, but not where the bank runs in
    for u, su in ((0.0, -1), (U, 1)):
        r = [
            (-0.18, Z0 - 0.42),
            (V0, Z0 - 0.42),
            (VB + 0.2, und(VB + 0.2)),
            (VB + 0.2, ZT + 0.75),
            (VT, ZT + 0.75),
            (V2, Z2 + 0.85),
            (V2 - 0.9, Z1 + 0.85),
            (-0.18, Z0 + 0.62),
        ]
        if landing and su == LS:
            r = r[:3] + [
                (VB + 0.2, ZT + 0.012),
                (VT, ZT + 0.012),
                (VT, ZT + 0.75),
                (V2, Z2 + 0.85),
                (V2, Z1 + 0.012),
                (VA, Z1 + 0.012),
                (VA, Z1 + 0.80),
                (-0.18, Z0 + 0.62),
            ]
        if way == su:
            r = r[:3] + [
                (VB + 0.2, ZT + 0.75),
                (VT, ZT + 0.75),
                (V2, Z2 + 0.85),
                (V2, Z1 + 0.012),
                (VA, Z1 + 0.012),
                (VA, Z1 + 0.80),
                (-0.18, Z0 + 0.62),
            ]
        [g.endcap("bconc", u + s, o, r) for s, o in ((su * 0.3, su), (0, -su))]
        for (va, za), (vb, zb_) in zip(r, r[1:] + r[:1]):
            g.quad("bhcop", [(u, va, za), (u + su * 0.3, va, za), (u + su * 0.3, vb, zb_), (u, vb, zb_)], (0, zb_ - za, -(vb - va)))
        for p, q in (
            ((-0.1, Z0 + 0.62), (V2 - 0.9, Z1 + 0.85) if not (landing and su == LS or way == su) else (VA, Z1 + 0.80)),
            ((V2, Z2 + 0.85), (VT, ZT + 0.75)),
        ):
            g.slope_rail("brailk", u + su * 0.15, (p, q), 0.62, 1.9)
        if not (open_end if u else open_start):
            gr = min(gz(np.clip(u, 0, U), v) for v in (0, 6, VW)) - 0.8
            g.endcap("bconc", u, su, [(0, gr), (VW, gr), (VW, und(VW) + 0.05), (V0, und(V0) + 0.05), (0, Z0 - 0.4)], 6.0)
    # stairs up the back to the walkway behind the last row; loudspeakers and small lamps on the parapet
    for q in (0.22, 0.5, 0.78):
        u = U * q
        e = gz(u, VB + 4)
        k = 3
        SB.stairs(
            g,
            u,
            VB + 0.25,
            VB + 4.4,
            None,
            w=5.0,
            top=ZT + 1.15,
            lid=False,
            bal=1.5,
            floors=[e + (ZT - e) * h / k for h in range(1, k + 1)],
        )
    for u in np.arange(9.0, U - 5, 25.4):
        g.bar("btruss", (u, VB - 0.1, ZT + 0.7), (u, VB - 0.1, ZT + 2.5), 0.09)
        g.box("bblk", u - 0.28, u + 0.28, VB - 0.5, VB - 0.12, ZT + 1.75, ZT + 2.35)
        g.box("bblk", u + 0.4, u + 0.75, VB - 0.45, VB - 0.15, ZT + 2.05, ZT + 2.4)
    if way:
        x0, x1 = (U + 0.3, U + way_len) if way > 0 else (-way_len, -0.3)
        g.box("bconc", x0, x1, VA - 0.6, V2 + 0.6, Z1 - 1.4, Z1 + 0.012, bottom=False, skip=("x0" if way > 0 else "x1",))
        [
            g.rail("bhrail", (x0 + 0.05, x1 - 0.05), v, Z1, 1.08, 1.5, (0.36, 0.72)) for v in (VA - 0.52, V2 + 0.52)
        ]  # the step in front of the opening, where the path on the bank arrives
    b.lv = dict(Z0=Z0, Z1=Z1, ZT=ZT, VA=VA, V2=V2, VT=VT, VB=VB, gz=gz)
    if landing:
        far = landing.pop("far", False)
        t = Turned(b) if far else b
        landing_stair(t, MS.G(t), **landing)
    print(f"  hairpin stand: {U:.0f} x {D:.1f} m, rows {N1} + {N2}, wall {Z0 - g0:.1f}, top {ZT - g0:.1f}")
    return b


class Turned:
    """a stand seen from its other end: what is drawn for u < 0 stands beyond the far end"""

    def __init__(s, b):
        s.b, s.U = b, b.L[-1]
        q = b.lv
        s.lv = dict(q, gz=lambda u, v: q["gz"](s.U - u, v))

    def xy(s, u, v):
        return s.b.xy(s.U - np.asarray(u, float), v)

    def add(s, key, V, N, UV, F):
        V, N = np.array(V, float), np.array(N, float)
        V[:, 0] = s.U - V[:, 0]
        N[:, 0] *= -1
        s.b.add(key, V, N, UV, np.asarray(F)[:, ::-1])


def landing_stair(b, g, v, e, aerials=True, foot=True):
    """beside the stand's first end (walk 908-911 s): a stair from the ground up along the seats to the top walkway, and off its middle a concrete platform level with the walkway between the tiers, where the path
    on the bank's crest arrives; railings all round, a dark opening under it next to the stair. u < 0: outside the stand; foot=False: no flight before the front wall (the track's fence is there), the stair starts at the first row behind a closed front"""
    q = b.lv
    Z0, Z1, ZT, VA, V2, VT, VB, gz = (q[k] for k in ("Z0", "Z1", "ZT", "VA", "V2", "VT", "VB", "gz"))
    a0, a1, ac = -0.30, -1.95, -2.10
    zg = gz(-1.1, -5.0)
    r0 = max(2, int(round((Z0 - zg) / 0.165)))
    vf = -r0 * 0.30
    fl = [(vf, zg, 0.0, Z0, r0), (0.0, Z0, VA, Z1, int(round((Z1 - Z0) / 0.165))), (V2, Z1, VT, ZT, int(round((ZT - Z1) / 0.165)))]
    fl = fl if foot else fl[1:]
    line = []
    for va, za, vb, zb, n in fl:
        dv, dz = (vb - va) / n, (zb - za) / n
        for k in range(n):
            x, z = va + k * dv, za + (k + 1) * dz
            g.quad("bconc", [(a1, x, z - dz), (a0, x, z - dz), (a0, x, z), (a1, x, z)], (0, -1, 0), 3.0)
            g.quad("bconc", [(a1, x, z), (a0, x, z), (a0, x + dv, z), (a1, x + dv, z)], (0, 0, 1), 3.0)
            g.quad(
                "bhcop",
                [(a1, x - 0.02, z - 0.045), (a0, x - 0.02, z - 0.045), (a0, x - 0.02, z + 0.004), (a1, x - 0.02, z + 0.004)],
                (0, -1, 0),
            )
        line += [(va, za), (vb, zb)]
    for v0, v1, z in ((VA, V2, Z1), (VT, VB, ZT)):
        g.quad("bconc", [(a1, v0, z), (a0, v0, z), (a0, v1, z), (a1, v1, z)], (0, 0, 1), 3.0)
    # the outer cheek: a wall under the whole stair with a low kerb over the steps, open to the platform at the middle walkway; an inner one where the stair stands before the stand
    lo = lambda x: gz(-1.1, x) - 0.7
    up = ([(vf, zg)] if foot else []) + [(0.0, Z0), (VA, Z1)]
    pu = [(V2, Z1), (VT, ZT), (VB + 0.2, ZT)]
    body = lambda ps, h: [(ps[0][0], lo(ps[0][0]))] + [(x, z + h) for x, z in ps] + [(ps[-1][0], lo(ps[-1][0]))]
    for ps, h in ((up, 0.22), ([(VA, Z1), (V2, Z1)], 0.0), (pu, 0.22)):
        for u, o in ((ac, -1), (a1, 1)):
            g.endcap("bconc", u, o, body(ps, h), 5.0)
        for (x0, z0), (x1, z1) in zip(ps, ps[1:]):
            g.quad("bhcop", [(ac, x0, z0 + h), (a1, x0, z0 + h), (a1, x1, z1 + h), (ac, x1, z1 + h)], (0, -(z1 - z0), x1 - x0), 3.0)
    if not foot:
        g.box("bconc", ac, a0, -0.16, 0.0, lo(0.0), Z0 + 0.95, 5.0, bottom=False)
        g.box("bhcop", ac - 0.03, a0 + 0.03, -0.19, 0.03, Z0 + 0.95, Z0 + 1.01)
    for u, o in ((a0 + 0.15, 1), (a0, -1)) if foot else ():
        g.endcap("bconc", u, o, body([(vf, zg), (0.0, Z0)], 0.22), 5.0)
    if foot:
        g.quad(
            "bhcop", [(a0, vf, zg + 0.22), (a0 + 0.15, vf, zg + 0.22), (a0 + 0.15, 0.0, Z0 + 0.22), (a0, 0.0, Z0 + 0.22)], (0, -1, 2), 3.0
        )
        g.quad("bconc", [(ac, vf, lo(vf)), (a0 + 0.15, vf, lo(vf)), (a0 + 0.15, vf, zg), (ac, vf, zg)], (0, -1, 0), 3.0)
    g.quad(
        "bconc", [(ac, VB + 0.2, lo(VB)), (0.0, VB + 0.2, lo(VB)), (0.0, VB + 0.2, ZT + 0.75), (ac, VB + 0.2, ZT + 0.75)], (0, 1, 0), 5.0
    )
    g.quad("bconc", [(ac, VB, ZT), (a0, VB, ZT), (a0, VB, ZT + 0.75), (ac, VB, ZT + 0.75)], (0, -1, 0), 5.0)
    g.quad("bhcop", [(ac, VB, ZT + 0.75), (0.0, VB, ZT + 0.75), (0.0, VB + 0.2, ZT + 0.75), (ac, VB + 0.2, ZT + 0.75)], (0, 0, 1))
    g.rail("brailk", (ac, 0.0), VB + 0.1, ZT + 0.75, 0.62, 2.1, (0.31,))
    um = (ac + a1) / 2
    for (x0, z0), (x1, z1) in (*zip(up, up[1:]), (pu[0], pu[1])):
        g.slope_rail("bhrail", um, ((x0, z0 + 0.22), (x1, z1 + 0.22)), 0.92, 1.7)
    g.slope_rail("bhrail", um, ((VT, ZT + 0.22), (VB + 0.1, ZT + 0.22)), 0.92, 1.7)
    if foot:
        g.slope_rail("bhrail", a0 + 0.075, ((vf, zg + 0.22), (-0.1, Z0 + 0.22)), 0.92, 1.7)
    # the platform: walls down into the ground, a coping, the opening with bars, railings with a gap for the path
    p0, p1, v0, v1 = -e, ac, VA - 0.35, VB - 0.6
    zb = min(gz(u, x) for u in np.linspace(p0, p1, 6) for x in (v0, v1)) - 0.8
    zc = Z1 - 0.26
    o0, o1 = p1 - 4.3, p1 - 0.7
    os_ = gz((o0 + o1) / 2, v0) + 0.15
    ot = Z1 - 0.95
    box_ = lambda x0, x1, z0, z1: g.quad("bconc", [(x0, v0, z0), (x1, v0, z0), (x1, v0, z1), (x0, v0, z1)], (0, -1, 0), 5.0)
    g.quad("bconc", [(p0, v0, Z1), (p1, v0, Z1), (p1, v1, Z1), (p0, v1, Z1)], (0, 0, 1), 3.0)
    box_(p0, o0, zb, zc)
    box_(o1, p1, zb, zc)
    box_(o0, o1, ot, zc)
    box_(o0, o1, zb, os_)
    for u in (o0, o1):
        g.quad("bhnich", [(u, v0, os_), (u, v0 + 0.8, os_), (u, v0 + 0.8, ot), (u, v0, ot)], (1 if u == o0 else -1, 0, 0))
    g.quad("bdark", [(o0, v0 + 0.8, os_), (o1, v0 + 0.8, os_), (o1, v0 + 0.8, ot), (o0, v0 + 0.8, ot)], (0, -1, 0))
    g.quad("bhnich", [(o0, v0, ot), (o1, v0, ot), (o1, v0 + 0.8, ot), (o0, v0 + 0.8, ot)], (0, 0, -1))
    g.quad("bhcop", [(o0, v0, os_), (o1, v0, os_), (o1, v0 + 0.8, os_), (o0, v0 + 0.8, os_)], (0, 0, 1))
    [g.box("bhrail", u - 0.02, u + 0.02, v0 + 0.10, v0 + 0.14, os_, ot, top=False, bottom=False) for u in np.arange(o0 + 0.15, o1, 0.24)]
    g.quad("bconc", [(p0, v0, zb), (p0, v1, zb), (p0, v1, zc), (p0, v0, zc)], (-1, 0, 0), 5.0)
    g.quad("bconc", [(p0, v1, zb), (p1 + 0.4, v1, zb), (p1 + 0.4, v1, zc), (p0, v1, zc)], (0, 1, 0), 5.0)
    for k, u in enumerate(
        (16.0, 18.4, 20.6, 22.8, 25.5, 28.0, 30.4) if aerials else ()
    ):  # the phone company's aerials along the back rail between the first two umbrellas
        g.bar("bhrail", (u, VB + 0.32, ZT + 0.2), (u, VB + 0.32, ZT + 3.0), 0.07)
        g.box("bhrail", u - 0.15, u + 0.15, VB + 0.12, VB + 0.26, ZT + (1.15 if k % 2 else 1.35), ZT + (2.75 if k % 2 else 3.05))
    c = 0.10
    g.box("bhcop", p0 - c, p1, v0 - c, v0, zc, Z1 + 0.012, skip=("x1", "y1"))
    g.box("bhcop", p0 - c, p1, v1, v1 + c, zc, Z1 + 0.012, skip=("y0",))
    g.box("bhcop", p0 - c, p0, v0, v1, zc, Z1 + 0.012, skip=("x1", "y0", "y1"))
    g.rail("bhrail", (p0 + 0.12, p1), v0 + 0.12, Z1, 1.08, 1.9, (0.36, 0.72))
    g.rail("bhrail", (p0 + 0.12, p1), v1 - 0.12, Z1, 1.08, 1.9, (0.36, 0.72))
    for x0, x1 in ((v0 + 0.12, v - 1.35), (v + 1.35, v1 - 0.12)):
        g.slope_rail("bhrail", p0 + 0.12, ((x0, Z1), (x1, Z1)), 1.08, 1.9)


def _less(a, c, holes):
    """the span a..c without the holes"""
    S = [(a, c)]
    for p, q in holes:
        S = [s for x, y in S for s in ((x, min(y, p)), (max(x, q), y)) if s[1] - s[0] > 0.02]
    return S


def broad_stair(g, gz, u, su, y0, y1, zt, U):
    """the wide, gentle stair from the ground up to the deck's end (aerial: 29 x 8 m, three landings): steps between two sloping cheeks, a darker wall set back under them, rails on both cheeks and two between"""
    o = lambda x: u + su * x
    ym = (y0 + y1) / 2
    base = gz(np.clip(o(28.0), -40, U + 40), ym)
    n = int(round((zt - base) / 0.155))
    h = (zt - base) / n
    land, w = 1.8, 0.30
    run = float(np.clip((29.3 - 3 * land) / n, 0.29, 0.42))
    line = [(0.2, zt)]
    x = 0.2
    z = zt
    cuts = [round(n * k / 4) for k in (1, 2, 3)]
    for j in range(1, n + 1):
        z = zt - j * h
        g.quad("bstep", [(o(x), y0, z), (o(x), y1, z), (o(x), y1, z + h), (o(x), y0, z + h)], (su, 0, 0), 2.0)
        g.quad(
            "bhcop",
            [(o(x + 0.012), y0, z + h - 0.05), (o(x + 0.012), y1, z + h - 0.05), (o(x + 0.012), y1, z + h), (o(x + 0.012), y0, z + h)],
            (su, 0, 0),
            2.0,
        )
        if j == n:
            break
        d = run + (land if j in cuts else 0.0)
        g.quad("bstep", [(o(x), y0, z), (o(x + d), y0, z), (o(x + d), y1, z), (o(x), y1, z)], (0, 0, 1), 2.0)
        if j in cuts:
            line += [(x, z), (x + land, z)]
        x += d
    line += [(x + 0.25, base)]
    e = x + 0.25
    gl = lambda x_, y: gz(np.clip(o(x_), -45, U + 45), y) - 0.6
    for y, s in ((y0, -1), (y1, 1)):
        for (xa, za), (xb, zb) in zip(line[:-1], line[1:]):
            up, dn = 0.32, 0.55
            za2, zb2 = max(za - dn, base - 0.3), max(zb - dn, base - 0.3)
            for yy, ss in ((y, -s), (y + s * w, s)):
                g.quad("bconc", [(o(xa), yy, za2), (o(xb), yy, zb2), (o(xb), yy, zb + up), (o(xa), yy, za + up)], (0, ss, 0), 5.0)
            g.quad("bhcop", [(o(xa), y, za + up), (o(xb), y, zb + up), (o(xb), y + s * w, zb + up), (o(xa), y + s * w, za + up)], (0, 0, 1))
            g.quad("bunder", [(o(xa), y, za2), (o(xb), y, zb2), (o(xb), y + s * w, zb2), (o(xa), y + s * w, za2)], (0, 0, -1))
            yi = y - s * 0.05
            g.quad(
                "bunder", [(o(xa), yi, gl(xa, y)), (o(xb), yi, gl(xb, y)), (o(xb), yi, zb2 + 0.05), (o(xa), yi, za2 + 0.05)], (0, s, 0), 5.0
            )
            [g.bar("bhrail", (o(xa), y + s * w / 2, za + up + k), (o(xb), y + s * w / 2, zb + up + k), 0.045) for k in (0.42, 0.85)]
            for q in np.linspace(0, 1, max(2, int((xb - xa) / 1.6) + 1)):
                xq, zq = xa + (xb - xa) * q, za + (zb - za) * q
                g.bar("bhrail", (o(xq), y + s * w / 2, zq + up), (o(xq), y + s * w / 2, zq + up + 0.85), 0.045)
        g.quad(
            "bconc",
            [(o(e), y, base - 0.6), (o(e), y + s * w, base - 0.6), (o(e), y + s * w, base + 0.32), (o(e), y, base + 0.32)],
            (su, 0, 0),
        )
    for k in (1, 2):  # the two rails between
        y = y0 + (y1 - y0) * k / 3
        for (xa, za), (xb, zb) in zip(line[:-1], line[1:]):
            [g.bar("bhrail", (o(xa), y, za + q), (o(xb), y, zb + q), 0.045) for q in (0.55, 0.95)]
            for q in np.linspace(0, 1, max(2, int((xb - xa) / 1.8) + 1)):
                xq, zq = xa + (xb - xa) * q, za + (zb - za) * q
                g.bar("bhrail", (o(xq), y, zq - 0.1), (o(xq), y, zq + 0.95), 0.05)
    g.quad(
        "bunder",
        [(o(0.1), y0 - w, gl(0.0, y0)), (o(0.1), y1 + w, gl(0.0, y1)), (o(0.1), y1 + w, zt - 0.5), (o(0.1), y0 - w, zt - 0.5)],
        (-su, 0, 0),
        5.0,
    )  # its high end, seen from under the deck


def back_stair(g, gz, u, VD, zt, W=4.2):
    """a stair block behind the deck (aerial: 9 x 10 m): down away from the deck, a landing, back again beside it; solid concrete under both flights, rails all round"""
    u0, u1, a1, b0 = u - W - 0.15, u + W + 0.15, u - 0.15, u + 0.15
    g0 = min(gz(q, v) for q in (u0, u1) for v in (VD, VD + 10))
    base = gz(u + W / 2, VD + 1.0)
    n = int(round((zt - base) / 0.16 / 2))
    h = (zt - base) / (2 * n)
    run = 0.30
    va, vb = VD, VD + n * run
    vl = vb + 2.0
    zm = zt - n * h
    gd = g0 - 0.7
    for (ua, ub), v0, s, z0 in (((u0 + 0.2, a1), va, 1, zt), ((b0, u1 - 0.2), vb, -1, zm)):
        for j in range(n):
            v, z = v0 + s * j * run, z0 - (j + 1) * h
            g.quad("bstep", [(ua, v, z), (ub, v, z), (ub, v, z + h), (ua, v, z + h)], (0, s, 0), 2.0)
            g.quad(
                "bhcop",
                [
                    (ua, v + s * 0.012, z + h - 0.05),
                    (ub, v + s * 0.012, z + h - 0.05),
                    (ub, v + s * 0.012, z + h),
                    (ua, v + s * 0.012, z + h),
                ],
                (0, s, 0),
                2.0,
            )
            if j < n - 1:
                g.quad("bstep", [(ua, v, z), (ub, v, z), (ub, v + s * run, z), (ua, v + s * run, z)], (0, 0, 1), 2.0)
    g.quad("bstep", [(u0 + 0.2, vb - run, zm), (a1, vb - run, zm), (a1, vb, zm), (u0 + 0.2, vb, zm)], (0, 0, 1), 2.0)
    g.quad("bconc", [(u0 + 0.2, vb, zm), (u1 - 0.2, vb, zm), (u1 - 0.2, vl - 0.2, zm), (u0 + 0.2, vl - 0.2, zm)], (0, 0, 1), 3.0)
    # the cheeks: outside of flight A, between the two, outside of flight B; each a solid wall with a coping, 0.32 m over the steps
    A, B = [(va, zt), (vb, zm)], [(va, base), (vb, zm)]
    up = 0.32

    def cheek(ua, ub, line, extra=()):
        P = [(v, z + up) for v, z in line] + list(extra)
        low = [(P[-1][0], gd), (P[0][0], gd)]
        for x, o in ((ua, -1), (ub, 1)):
            g.endcap("bconc", x, o, P + low, 5.0)
        for (v0, z0), (v1, z1) in zip(P, P[1:]):
            g.quad("bhcop", [(ua, v0, z0), (ub, v0, z0), (ub, v1, z1), (ua, v1, z1)], (0, -(z1 - z0), v1 - v0), 3.0)
        for (v, z), o in ((P[0], -1), (P[-1], 1)):
            g.quad("bconc", [(ua, v, gd), (ub, v, gd), (ub, v, z), (ua, v, z)], (0, o, 0), 5.0)
        x = (ua + ub) / 2
        for (v0, z0), (v1, z1) in zip(P, P[1:]):
            g.slope_rail("bhrail", x, ((v0, z0), (v1, z1)), 0.85, 1.7)

    L_ = [(vb + 0.001, zm + up), (vl, zm + up)]
    cheek(u0, u0 + 0.2, A, L_)
    cheek(u1 - 0.2, u1, B, L_)
    cheek(a1, b0, A)
    g.box("bconc", u0 + 0.2, u1 - 0.2, vl - 0.2, vl, gd, zm + up, 5.0, bottom=False, skip=("x0", "x1"))
    g.quad(
        "bhcop",
        [
            (u0 + 0.2, vl - 0.2, zm + up + 0.003),
            (u1 - 0.2, vl - 0.2, zm + up + 0.003),
            (u1 - 0.2, vl, zm + up + 0.003),
            (u0 + 0.2, vl, zm + up + 0.003),
        ],
        (0, 0, 1),
    )
    g.rail("bhrail", (u0 + 0.1, u1 - 0.1), vl - 0.1, zm + up, 0.85, 1.7, (0.42,))
    g.quad(
        "bconc", [(u0, va + 0.004, gd), (a1, va + 0.004, gd), (a1, va + 0.004, zt - 0.7), (u0, va + 0.004, zt - 0.7)], (0, -1, 0), 5.0
    )  # its high side, seen from under the deck


def covered(m, ground, front, seats, deck, art_u, stair=None, tower=None, blocks=(), gate=None):
    """a stand under its red cover (584-608 s): cover from the front wall to the last row, concrete left bare at both ends, a wide deck behind it; stair: at this point (near one end) a long stair climbs up to the deck from outside; tower: the end near this point has a stair tower beside it; gate: how far back the way across to it opens in the deck's end"""
    F, K = set_line(front, seats, 6.0)
    b = T1S.Bend(m, F, K)
    g = MS.G(b)
    L = b.L
    U = L[-1]
    D = b.depth
    pairs = list(zip(L[:-1], L[1:]))
    gz = lambda u, v: float(ground(*b.xy(u, v)[0]))
    g0 = float(np.median([gz(u, 0) for u in L]))
    Z0, ZT = g0 + 1.9, g0 + 8.3
    fl = lambda key, v0, v1, z0, z1, out, s=pairs, **q: [
        g.quad(key, [(a, v0, z0), (c, v0, z0), (c, v1, z1), (a, v1, z1)], out, **q) for a, c in s
    ]
    E = 1.7
    DD = float(np.linalg.norm(np.asarray(deck, float).mean(0) - np.asarray(seats, float).mean(0)))
    VD = D + max(6.0, DD)
    for a, c in pairs:
        gr = min(gz(a, 0), gz(c, 0)) - 0.8
        g.quad(
            "bhwall",
            [(a, 0, gr), (c, 0, gr), (c, 0, Z0), (a, 0, Z0)],
            (0, -1, 0),
            uv=[(a / 6.35, (Z0 - gr) / 3.4), (c / 6.35, (Z0 - gr) / 3.4), (c / 6.35, 0), (a / 6.35, 0)],
        )
    # the cover: a hand's height over the steps, sagging a little between its ropes, turned down over the wall
    N = 10
    xs = np.linspace(E, U - E, int(U / 3.0) + 1)
    vs = np.linspace(-0.06, D + 0.1, N + 1)
    sag = lambda k: 0.05 * np.sin(np.pi * ((k * 2.5) % 1.0))
    zc = [Z0 + 0.28 + (ZT + 0.3 - Z0 - 0.28) * k / N - sag(k / N) for k in range(N + 1)]
    prof = [(-0.07, Z0 - 0.35)] + list(zip(vs, zc))
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(np.array(prof), axis=0).T))]
    for a, c in zip(xs[:-1], xs[1:]):
        for (va, za), (vb, zb), p, q in zip(prof[:-1], prof[1:], d[:-1], d[1:]):
            t = lambda u, y: ((u - E) / (U - 2 * E) * art_u, 1 - y / d[-1])
            g.quad("bhcover", [(a, va, za), (c, va, za), (c, vb, zb), (a, vb, zb)], (0, -1, 1), uv=[t(a, p), t(c, p), t(c, q), t(a, q)])
    for u, s in ((E, -1), (U - E, 1)):
        r = prof[1:] + [(D + 0.1, ZT), (0, Z0)]
        g.endcap("bhcovers", u, s, r)
    # bare steps at both ends, the raking side wall with a rail
    k = int(round(D / 0.8))
    dv, dz = D / k, (ZT - Z0) / k
    for a, c in ((0.0, E), (U - E, U)):
        for j in range(k):
            v, z = j * dv, Z0 + j * dz
            g.quad("bconc", [(a, v, z - (dz if j else 0)), (c, v, z - (dz if j else 0)), (c, v, z), (a, v, z)], (0, -1, 0)) if j else None
            g.quad("bconc", [(a, v, z), (c, v, z), (c, v + dv, z), (a, v + dv, z)], (0, 0, 1))
    fl("bconc", D, VD, ZT, ZT, (0, 0, 1))
    fl("bunder", D - 2.0, VD, ZT - 0.7, ZT - 0.7, (0, 0, -1))
    te = None if tower is None else min((0.0, U), key=lambda u: np.linalg.norm(b.xy(u, 0)[0] - tower))
    sh = list(pairs)
    ends_ = [min(np.arange(6.0, U - 5.9, 0.25), key=lambda u: np.linalg.norm(b.xy(u, VD + 4.0)[0] - q)) for q in blocks]
    sh = [(p, q) for a_, c_ in sh for p, q in _less(a_, c_, [(u - 4.15, u - 0.15) for u in ends_])]
    fl("bconc", VD, VD, ZT - 0.7, ZT, (0, 1, 0), tile=6.0)
    fl("bconc", VD, VD, ZT, ZT + 1.05, (0, 1, 0), sh, tile=6.0)
    fl("bconc", VD - 0.2, VD - 0.2, ZT, ZT + 1.05, (0, -1, 0), sh)
    fl("bhcop", VD - 0.2, VD, ZT + 1.05, ZT + 1.05, (0, 0, 1), sh)
    fl("bconc", D + 0.12, D + 0.12, ZT, ZT + 0.5, (0, 1, 0))
    fl("bconc", D, D, ZT, ZT + 0.5, (0, -1, 0))
    fl("bhcop", D, D + 0.12, ZT + 0.5, ZT + 0.5, (0, 0, 1))
    VW = D + 1.2
    for a, c in pairs:
        gb = min(gz(a, VW), gz(c, VW)) - 0.8
        h = ZT - 0.7 - gb
        g.quad(
            "bbackb",
            [(a, VW, gb), (c, VW, gb), (c, VW, ZT - 0.7), (a, VW, ZT - 0.7)],
            (0, 1, 0),
            uv=[(a / 11.5, h / 12), (c / 11.5, h / 12), (c / 11.5, 0), (a / 11.5, 0)],
        )
        g.rail("brailk", (a, c), D + 0.06, ZT + 0.5, 0.55, 2.0, (0.28,))
    for i, u in enumerate(L):
        if i % 2 == 0:
            w = float(np.clip(u, 0.5, U - 0.5))
            g.box("bcol", w - 0.35, w + 0.35, VD - 1.6, VD - 0.9, gz(w, VD - 1) - 0.8, ZT - 0.68, 4.0, top=False, bottom=False)
    for u, su in ((0.0, -1), (U, 1)):
        gr = min(gz(u, v) for v in (0, D / 2, D, VW)) - 0.9
        r = [(-0.05, gr), (VW, gr), (VW, ZT + 0.95), (D - 0.3, ZT + 0.95), (0.6, Z0 + 0.95), (-0.05, Z0 + 0.95)]
        g.endcap("bconc", u + su * 0.25, su, r, 6.0)
        g.endcap("bconc", u, -su, r, 6.0)
        for (va, za), (vb, zb) in zip(r[2:], r[3:] + r[:1]):
            g.quad("bhcop", [(u, va, za), (u + su * 0.25, va, za), (u + su * 0.25, vb, zb), (u, vb, zb)], (0, zb - za, -(vb - va)))
        here = stair is not None and np.linalg.norm(b.xy(u, 0)[0] - stair) <= np.linalg.norm(b.xy(U - u, 0)[0] - stair)
        y0, y1 = (D + 1.2, min(D + 9.0, VD - 0.6)) if here or gate is None else (gate - 1.0, gate + 1.0)
        way = (
            ((D, y0), (y1, VD)) if here or gate is not None and te == u else ((D, VD),)
        )  # the stair's width in the deck's end, or the way across to the tower
        a_, b_ = u + su * 0.25, u + su * 0.95
        Q = [(-0.05, Z0 + 0.95), (0.6, Z0 + 0.95), (D - 0.3, ZT + 0.95), (VD if not here else D + 0.9, ZT + 0.95)]
        dn = lambda i: (1.35, 1.75, 1.95, 1.95)[i]  # the thick raking edge that stands out over the end wall (sprint 2024 from the air)
        if len(way) > 1 and not here:
            Q[3] = (gate - 1.15, ZT + 0.95)
        for i in range(3):
            (va, za), (vb, zb) = Q[i], Q[i + 1]
            ya_, yb_ = za - dn(i), zb - dn(i + 1)
            g.quad("bhcop", [(a_, va, za), (b_, va, za), (b_, vb, zb), (a_, vb, zb)], (0, za - zb, vb - va))
            g.quad("bconc", [(b_, va, ya_), (b_, vb, yb_), (b_, vb, zb), (b_, va, za)], (su, 0, 0), 6.0)
            g.quad("bconc", [(a_, va, ya_), (b_, va, ya_), (b_, vb, yb_), (a_, vb, yb_)], (0, zb - za, va - vb), 6.0)
        for k_, o_ in ((0, -1), (3, 1)):
            v_, z_ = Q[k_]
            g.quad("bconc", [(a_, v_, z_ - dn(k_)), (b_, v_, z_ - dn(k_)), (b_, v_, z_), (a_, v_, z_)], (0, o_, 0), 6.0)
        for x, o in ((u + su * 0.2, su), (u, -su)):  # the deck's end: its edge, the parapet on it (open where the stair arrives)
            g.quad("bconc", [(x, D, ZT - 0.7), (x, VD, ZT - 0.7), (x, VD, ZT), (x, D, ZT)], (o, 0, 0), 6.0)
            for ya, yb in way:
                g.quad("bconc", [(x, ya, ZT), (x, yb, ZT), (x, yb, ZT + 1.05), (x, ya, ZT + 1.05)], (o, 0, 0), 6.0)
        for ya, yb in way:
            g.quad(
                "bhcop", [(u, ya, ZT + 1.05), (u + su * 0.2, ya, ZT + 1.05), (u + su * 0.2, yb, ZT + 1.05), (u, yb, ZT + 1.05)], (0, 0, 1)
            )
        if here or len(way) > 1:
            g.quad(
                "bconc",
                [(u, y0, ZT + 0.012), (u + su * 0.2, y0, ZT + 0.012), (u + su * 0.2, y1, ZT + 0.012), (u, y1, ZT + 0.012)],
                (0, 0, 1),
            )
            [
                g.quad("bconc", [(u, y, ZT), (u + su * 0.2, y, ZT), (u + su * 0.2, y, ZT + 1.05), (u, y, ZT + 1.05)], (0, s, 0))
                for y, s in ((y0, 1), (y1, -1))
            ]
        g.quad("bconc", [(u, VD, ZT - 0.7), (u + su * 0.2, VD, ZT - 0.7), (u + su * 0.2, VD, ZT + 1.05), (u, VD, ZT + 1.05)], (0, 1, 0))
        g.quad("bunder", [(u, D, ZT - 0.7), (u + su * 0.2, D, ZT - 0.7), (u + su * 0.2, VD, ZT - 0.7), (u, VD, ZT - 0.7)], (0, 0, -1))
        if here:
            broad_stair(g, gz, u, su, y0, y1, ZT, U)
    for u in ends_:
        back_stair(g, gz, u, VD, ZT)
    print(f"  covered stand: {U:.0f} x {D:.1f} m, deck to {VD:.1f}")
    b.deck, b.top = VD, ZT
    return b


def lattice_tower(m, c, u, h, g, w=3.1):
    """a stair tower behind the deck's end (walk 584-600 s): posts and a floor every two metres, wrapped all round in pale weathered sheets two metres high, a rail standing over the open top"""
    v = np.array([-u[1], u[0]])
    sq = lambda k: [c + u * a + v * b for a, b in ((-k, -k), (k, -k), (k, k), (-k, k))]
    R = sq(w)
    run = 0.0
    for p, q in zip(R, R[1:] + R[:1]):
        L = np.linalg.norm(q - p)
        a, b = run / 8.0, (run + L) / 8.0
        run += L + 1.3
        m._quad("bhscaf", (*p, g - 0.4), (*q, g - 0.4), (*q, g + h), (*p, g + h), [(a, h / 8.0), (b, h / 8.0), (b, 0), (a, 0)])
    bar = lambda p, q, z0, z1, k=0.035: m.prism(
        "bsteel", [p, q, q + (n_ := np.array([-(q - p)[1], (q - p)[0]]) / np.linalg.norm(q - p) * k), p + n_], z0, z1
    )
    I = sq(w - 0.06)
    for p, q in zip(I, I[1:] + I[:1]):
        for k in range(4):
            r = p + (q - p) * k / 3 if k < 3 else None
            r is None or m.prism(
                "bsteel",
                [r + u * x + v * y for x, y in ((-0.03, -0.03), (0.03, -0.03), (0.03, 0.03), (-0.03, 0.03))],
                g + h - 0.2,
                g + h + 1.05,
            )
        for z in (0.5, 1.0):
            bar(p, q, g + h + z, g + h + z + 0.05)
    for z in np.arange(2.0, h + 0.1, 2.0):
        m.prism("bhplank", sq(w - 0.1), g + z - 0.12, g + z, tile=2.0, bottom=True)


# ---- the umbrellas ------------------------------------------------------------------------------------------------------
SEAMS = 32
HEAD = 12.0  # the top of the stands' back rail over the straight's level


def umbrella(m, c, a, R, rim, g, to_track, lathe):
    """c the rim's centre, a the column's foot, both on the ground plan; rim: height of the rim over 0; the fabric hangs from a white rim tube down to an open ring round the column"""
    ring = 2.1
    zr = rim - 5.05
    n = SEAMS * 2 + 1
    ang = np.linspace(0, 2 * np.pi, n)
    prof = [
        (r_, zr + (rim - 0.12 - zr) * (0.84 * x + 0.16 * (1 - (1 - x) ** 2.2)), x)
        for x in (0.0, 0.05, 0.14, 0.33, 0.58, 0.82, 1.0)
        for r_ in (ring + (R - 0.10 - ring) * x,)
    ]  # as good as straight, from the ring to the rim (walk 910, 924 s)

    def skin(key, prof, flip=False):
        P = np.stack(
            [
                np.stack([a[0] + (c[0] - a[0]) * t + r * np.cos(ang), a[1] + (c[1] - a[1]) * t + r * np.sin(ang), np.full(n, z)], -1)
                for r, z, t in prof
            ],
            1,
        )
        s = np.r_[0, np.cumsum(np.hypot(*np.diff(np.array(prof)[:, :2], axis=0).T))]
        s = s / s[-1]
        m.grid(key, P, np.stack(np.broadcast_arrays(ang[:, None] / (2 * np.pi) * SEAMS / 4, 1 - s[None]), -1), flip=flip)

    skin("cano_under", prof)
    m.d["cano_under"][1][-1][:] = (0.0, 0.0, 1.0)  # the fabric lets the light through: lit like its top
    skin("cano_shade", [(r, z - 0.6, t) for r, z, t in prof])
    skin("cano_top", [(r, z + 0.05, t) for r, z, t in prof[::-1]])
    lathe(m, "cano_rimg", c, [(R - 0.30, rim - 0.22), (R - 0.04, rim - 0.30), (R + 0.06, rim - 0.06)], 49)
    lathe(
        m,
        "cano_rim",
        c,
        [
            (R + 0.05, rim - 0.20),
            (R + 0.22, rim - 0.06),
            (R + 0.27, rim + 0.12),
            (R + 0.17, rim + 0.30),
            (R - 0.05, rim + 0.36),
            (R - 0.24, rim + 0.24),
            (R - 0.27, rim + 0.04),
        ],
        49,
    )  # a stout white tube (walk 912 s)
    lathe(
        m,
        "cano_rim",
        a,
        [(0.70, zr - 0.20), (ring - 0.10, zr - 0.20), (ring + 0.16, zr - 0.10), (ring + 0.18, zr + 0.16), (ring - 0.02, zr + 0.24)],
        33,
    )
    lathe(
        m, "cano_rimg", a, [(ring - 0.62, zr - 0.215), (ring - 0.36, zr - 0.215)], 33
    )  # the collar: a flat white disc with a grey ring of lights
    lathe(m, "bcolumn", a, [(0.86, g - 0.6), (0.84, g + 4.0), (0.74, zr + 0.4), (0.50, rim - 1.0)], 17)
    lathe(
        m,
        "cano_rim",
        a,
        [
            (0.50, rim - 1.0),
            (0.44, rim + 3.1),
            (0.52, rim + 3.15),
            (0.52, rim + 3.45),
            (0.44, rim + 3.5),
            (0.20, rim + 9.9),
            (0.28, rim + 9.98),
            (0.31, rim + 10.2),
            (0.24, rim + 10.4),
            (0.03, rim + 10.52),
        ],
        17,
    )  # the mast over the cloth is painted white and runs to a slim tip with a ball (walk 910, 922 s; race lap 1 from the air)
    G_ = MS.G(m)
    for t in np.linspace(0, 2 * np.pi, 9)[:-1]:  # struts from the column to the ring, stays from the mast to the rim
        d = np.array([np.cos(t), np.sin(t)])
        G_.bar("bcolumn", (*(a + d * 0.7), zr - 0.85), (*(a + d * (ring - 0.5)), zr - 0.20), 0.12)
    for t in np.linspace(0, 2 * np.pi, 13)[:-1]:
        B = c + np.array([np.cos(t), np.sin(t)]) * (R - 1.0)
        d = (B - a) / np.linalg.norm(B - a)
        q = np.array([-d[1], d[0]]) * 0.035
        A = a + d * 0.2
        za, zb = rim + 3.3, rim + 0.2
        m.quad("cano_stay", (*(A + q), za), (*(B + q), zb), (*(B - q), zb), (*(A - q), za))
    r_ = np.random.default_rng(int(abs(a[0] * 7 + a[1] * 3)) % 9999)
    f = np.asarray(to_track, float)
    f = f / np.linalg.norm(f)
    s = np.array([-f[1], f[0]])
    for x in (-1.45, -0.95, 0.95, 1.5):  # loudspeakers and lamps on a frame round the column's foot, over the back rail
        z = HEAD + 0.05 + 0.45 * r_.random()
        w_, h_ = 0.24 + 0.1 * r_.random(), 0.55 + 0.35 * r_.random()
        p = a + s * x + f * 0.75
        m.prism("bblk", [p + s * i * w_ + f * j * 0.22 for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))], z, z + h_, tile=2.0, bottom=True)
        G_.bar("bblk", (*(a + f * 0.75 + s * x), z + 0.12), (*(a + s * np.sign(x) * 0.6), z + 0.12), 0.07)
    k = np.arctan2(to_track[1], to_track[0])  # small floodlights on the rim, looking at the track
    for s in (-0.62, 0.62):
        for j in range(4):
            t = k + s + (j - 1.5) * 0.042
            d = np.array([np.cos(t), np.sin(t)])
            e = np.array([-d[1], d[0]])
            p = c + d * (R + 0.05)
            m.prism(
                "bhlamp",
                [p + d * x + e * y for x, y in ((0.0, -0.20), (0.34, -0.20), (0.34, 0.20), (0.0, 0.20))],
                rim + 0.42,
                rim + 0.80,
                tile=2.0,
                bottom=True,
            )
            m.prism(
                "bhlamp",
                [p + d * x + e * y for x, y in ((0.05, -0.04), (0.13, -0.04), (0.13, 0.04), (0.05, 0.04))],
                rim,
                rim + 0.44,
                tile=2.0,
                top=False,
            )


# ---- textures and materials ---------------------------------------------------------------------------------------------
def tex_fabric(noise, W=1024, H=256, c=(238, 227, 201), seam=(112, 104, 90)):
    """four panels of the umbrellas' cloth, apex at the bottom: smooth warm cream, thin dark welded seams, a little duller towards the ring (walk 860-932 s)"""
    r = np.random.default_rng(61)
    v = 1 + 0.010 * noise(r, W, 3.0)[:H]
    y = np.linspace(0, 1, H)[:, None]
    v = v * (1.0 - 0.08 * np.clip((y - 0.55) / 0.45, 0, 1))
    im = np.stack([v * q for q in c], -1)
    for k in range(4):
        im[:, max(0, k * 256 - 2) : k * 256 + 2] = seam
    im[:, -2:] = seam
    im[:3] = tuple(int(q * 0.94) for q in c)
    return Image.fromarray(np.clip(im, 0, 255).astype(np.uint8))


def tex_wall(noise, W=1024, H=544):
    """the wall under the seats, 6.35 x 3.4 m (walk 916-932 s): brown-grey concrete cast behind boards, a joint every 60 cm, long dark runs from the coping, damp and dust at the foot"""
    from scipy.ndimage import gaussian_filter

    r = np.random.default_rng(62)
    y, x = np.mgrid[0:H, 0:W].astype(float)
    v = 190 + 6.0 * noise(r, W, 1.4)[:H] + 4.0 * noise(r, W, 3.0)[:H]
    bd = 96
    v += np.repeat(r.normal(0, 3.2, H // bd + 1), bd)[:H, None]
    n = np.zeros(W)  # the runs: many thin, a few broad, each its own length
    run = np.zeros((H, W))
    for _ in range(90):
        c, w_, l_, d = (
            r.uniform(0, W),
            r.choice([3, 5, 9, 22], p=[0.45, 0.3, 0.17, 0.08]),
            r.uniform(0.15, 1.0) ** 1.5 * H,
            r.uniform(8, 30),
        )
        dx = np.abs((x[0] - c + W / 2) % W - W / 2)
        run += d * np.exp(-((dx / w_) ** 2))[None] * np.clip(1 - y / l_, 0, 1) ** 0.7
    v -= gaussian_filter(run, (6, 0.8), mode=("nearest", "wrap"))
    v -= 16 * np.clip((y - H * 0.72) / (H * 0.28), 0, 1) ** 1.6
    v[::bd] -= 26
    v[1::bd] -= 14
    v[2::bd] += 5
    v[:, :3] -= 24
    v[:, W // 2 : W // 2 + 3] -= 18
    v[:14] -= 22 * np.linspace(1, 0, 14)[:, None]
    return Image.fromarray(np.clip(np.stack([v * 1.035, v * 0.985, v * 0.94], -1), 0, 255).astype(np.uint8))


def tex_scaffold(W=512, H=512):
    """the sheets round a stair tower, 8 x 8 m: grey cloth in lengths two metres high, each hung a little differently, a dark lap where one covers the next, soft folds, the tubes behind just showing"""
    from scipy.ndimage import gaussian_filter

    r = np.random.default_rng(63)
    y, x = np.mgrid[0:H, 0:W].astype(float)
    X = x / W * 8
    a = np.zeros((H, W, 3))
    edge = []
    wave = lambda k, s: sum(s * r.uniform(0.4, 1) * np.sin(2 * np.pi * (f * X / 8 + r.uniform(0, 1))) for f in k)
    lap = [n * H / 4 + wave((1, 2, 3, 5), 1.6) for n in range(5)]
    lap[4] = lap[0] + H
    fold = sum(gaussian_filter(r.normal(0, 1, (H, W)), s_, mode="wrap") * k for s_, k in (((22, 5), 95), ((9, 26), 80), ((3, 3), 9)))
    base = np.array([158, 153, 146.0])
    v = np.full((H, W), 1.0)
    for n in range(-1, 4):
        lo = lap[n] if n >= 0 else lap[3] - H
        hi = lap[n + 1] if n >= 0 else lap[0]
        t = (y - lo) / (hi - lo)
        q = (t >= 0) & (t < 1)
        v = np.where(q, r.uniform(0.93, 1.06) * (1.05 - 0.12 * t), v)
        v = np.where(q & (t < 0.035), v * 0.62, v)
        v = np.where(q & (t > 0.96), v * 1.08, v)
    for px in range(0, 8, 2):
        v *= 1 - 0.13 * np.exp(-(((X - px - 0.06) / 0.05) ** 2)) - 0.0
    a = base * (v * (1 + fold / 100))[..., None]
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def cover_art(BT, W, H):
    """the red cover, one repeat of 53 x 10.6 m: the city's name in Chinese and in Latin letters, white, a little dirt and the folds of the cloth"""
    g = f'<rect width="{W}" height="{H}" fill="#C43C59"/>'
    for k in range(1, 9):
        g += f'<rect x="{W * k / 9:.0f}" width="{W * 0.0012:.1f}" height="{H}" fill="#A02A42" opacity="0.55"/>'
    for y in (0.24, 0.49, 0.74):
        g += f'<rect y="{H * y:.0f}" width="{W}" height="{H * 0.008:.1f}" fill="#AC3048" opacity="0.5"/>'
    return (
        g
        + BT.word("zh_sh", W * 0.215, H * 0.50, H * 0.60, "#F4ECEA")[0]
        + BT.word("sh_bold", W * 0.69, H * 0.50, 0, "#F4ECEA", w=W * 0.47)[0]
    )


def canopy_materials(w, noise, png):
    t = w.texture(png(tex_fabric(noise)), repeat=True)
    return {
        "cano_under": w.material("Bld_Canopy_Under", (0.74, 0.725, 0.69), 0.8, tex=t),
        "cano_top": w.material(
            "Bld_Canopy_Top",
            (0.97, 0.965, 0.955),
            0.75,
            tex=w.texture(png(tex_fabric(noise, 512, 128, (252, 247, 238), (176, 171, 161))), repeat=True),
        ),  # from above the cloth is almost white (race 2024 from the air)
        "cano_rim": w.material("Bld_Canopy_Rim", (0.90, 0.90, 0.89), 0.55, double=True),
        "cano_rimg": w.material("Bld_Canopy_Rim_Under", (0.84, 0.83, 0.81), 0.6, double=True),
        "cano_stay": w.material("Bld_Canopy_Stay", (0.86, 0.87, 0.88), 0.5, double=True),
        "cano_shade": w.material("Bld_Canopy_Shade", (1, 1, 1), 1.0, alpha="BLEND"),
    }


def materials(w, tx, conc, brand, png, noise, art):
    _tw = tx(png(tex_wall(noise)))
    return {
        "bhwallp": w.material("Bld_Hairpin_Wall_Pale", (1.0, 0.985, 0.95), 0.94, tex=_tw),
        "bhwall": w.material("Bld_Hairpin_Wall", (0.46, 0.46, 0.46), 0.94, tex=_tw),
        "bhcop": w.material("Bld_Hairpin_Coping", (0.60, 0.61, 0.60), 0.9, tex=conc),
        "bhnich": w.material("Bld_Hairpin_Niche", (0.115, 0.108, 0.10), 0.92, tex=conc),
        "bhrail": w.material("Bld_Hairpin_Rail", (0.52, 0.53, 0.53), 0.5, metal=0.4),
        "bhlamp": w.material("Bld_Rim_Lamp", (0.16, 0.17, 0.18), 0.5, metal=0.3),
        "bhcover": w.material("Bld_Stand_Cover", (1, 1, 1), 0.72, tex=tx(art(brand, "lc_t11_cover", 4096, 819, (2048, 410), cover_art))),
        "bhcovers": w.material("Bld_Stand_Cover_Side", (0.56, 0.050, 0.105), 0.75, double=True),
        "bhscaf": w.material("Bld_Scaffold_Lattice", (1, 1, 1), 0.85, tex=tx(png(tex_scaffold())), double=True),
        "bhplank": w.material("Bld_Scaffold_Plank", (0.36, 0.34, 0.31), 0.9),
    }
