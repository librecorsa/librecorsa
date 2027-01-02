"""The helicopter base behind the pit entry: the low glass hall under its wide white roof, two white site cabins beside it, the
ambulance helicopter on its pad. Set out from the satellite picture, looks from the race broadcasts' helicopter shots.
All plans in true metres; the mesh wants the buildings' own axes (local)."""

import numpy as np

HALL = np.array(
    [(299.2, -87.2), (325.8, -80.5), (319.3, -52.0), (293.0, -58.5)]
)  # the roof's corners, counter-clockwise: the glass front with the garage lies between the 2nd and the 3rd
PAD = dict(hub=(347.2, -52.6), nose=(-0.075, -0.997))
CABINS = [((314.4, -47.0), 6.1, 2.45, 2.55), ((315.6, -39.6), 6.1, 2.45, 2.55)]  # middle, length along the front's direction, depth, height


def _u(a, b):
    v = np.asarray(b, float) - np.asarray(a, float)
    return v / np.linalg.norm(v)


def hall(B, m):
    P = lambda q, z: (*B.local(np.asarray(q, float)[None])[0], z)
    c = HALL.mean(0)
    g = min(B.ground(*B.local(q[None])[0]) for q in np.vstack([HALL, c]))
    g1 = B.ground(*B.local(c[None])[0])
    g = 0.5 * (g + g1)
    n = len(HALL)
    t = [_u(HALL[i], HALL[(i + 1) % n]) for i in range(n)]

    def ring(d):  # the roof's outline moved in by d metres
        o = []
        for i in range(n):
            a, b = t[i - 1], t[i]
            na, nb = np.array([-a[1], a[0]]), np.array([-b[1], b[0]])
            o.append(HALL[i] + np.linalg.solve(np.array([na, nb]), [d, d]))
        return np.array(o)

    W, H = ring(1.65), 4.25
    lc = lambda R: B.local(R)

    # ---- walls: glass with white rails; the garage in the front with its grey frame, a floor and walls behind the opening; a white-framed door at the right
    def wall(a, b, z0, z1, key, tile=5.4):
        m.quad(key, P(a, z0), P(b, z0), P(b, z1), P(a, z1), tile=tile)

    f = W[1:3]
    L = np.linalg.norm(f[1] - f[0])
    d = t[1]
    out = np.array([d[1], -d[0]])
    at = lambda s, o=0.0: f[0] + d * s + out * o
    G0, G1, GF, GH = 6.35, 12.0, 13.5, 3.05
    for i in (0, 2, 3):
        wall(W[i], W[(i + 1) % 4], g - 0.6, g + H, "bglass")
    wall(at(0), at(G0 - 0.25), g - 0.6, g + H, "bglass")
    wall(at(GF), at(L), g - 0.6, g + H, "bglass")
    wall(at(G0 - 0.25), at(GF), g + GH + 0.55, g + H, "bglass")

    def slab(s0, s1, z0, z1, o0, o1, key, tile=3.0):
        m.prism(key, lc(np.array([at(s0, o0), at(s1, o0), at(s1, o1), at(s0, o1)])), z0, z1, tile=tile, top=True, bottom=True)

    slab(G0 - 0.25, GF, g + GH, g + GH + 0.55, -0.10, 0.07, "bpillar")
    slab(G0 - 0.25, G0, g - 0.6, g + GH, -0.10, 0.07, "bpillar")
    slab(G1, GF, g - 0.6, g + GH, -0.10, 0.07, "bpillar")
    Dp = -7.0
    q0, q1, r0, r1 = at(G0), at(G1), at(G0, Dp), at(G1, Dp)
    m.quad("bgarwall", P(r0, g), P(r1, g), P(r1, g + GH), P(r0, g + GH), tile=3.0)
    m.quad("bgarwall", P(q0, g), P(r0, g), P(r0, g + GH), P(q0, g + GH), tile=3.0)
    m.quad("bgarwall", P(r1, g), P(q1, g), P(q1, g + GH), P(r1, g + GH), tile=3.0)
    m.quad("bgarwall", P(r0, g + GH), P(r1, g + GH), P(q1, g + GH), P(q0, g + GH), tile=3.0)
    m.quad("bgarfloor", P(q0, g + 0.02), P(q1, g + 0.02), P(r1, g + 0.02), P(r0, g + 0.02), tile=3.0)
    for i in range(4):  # white rails round all four sides, posts at the corners
        a, b = W[i], W[(i + 1) % 4]
        l = np.linalg.norm(b - a)
        e = (b - a) / l
        o = np.array([e[1], -e[0]])
        for z in np.arange(0.62, H - 0.3, 0.72):
            for s0, s1 in ((0.0, G0 - 0.25), (GF, l)) if i == 1 and z < GH + 0.5 else ((0.0, l),):
                m.prism(
                    "bplain",
                    lc(np.array([a + e * s0, a + e * s1, a + e * s1 + o * 0.055, a + e * s0 + o * 0.055])),
                    g + z,
                    g + z + 0.075,
                    tile=4.0,
                    bottom=True,
                )
        for s in np.arange(0.0, l + 0.1, l / round(l / 3.3)):
            s = min(max(s, 0.06), l - 0.06)
            (i == 1 and G0 - 0.3 < s < GF) or m.prism(
                "bsteel2",
                lc(np.array([a + e * (s - 0.045), a + e * (s + 0.045), a + e * (s + 0.045) + o * 0.04, a + e * (s - 0.045) + o * 0.04])),
                g - 0.4,
                g + H,
                tile=4.0,
                top=False,
            )
    slab(L - 4.0, L - 2.85, g - 0.3, g + 2.45, 0.0, 0.085, "bplain")
    slab(L - 3.88, L - 2.97, g + 0.02, g + 2.33, 0.02, 0.10, "bwalld")
    # ---- the roof: a deep white edge that slopes up to a gutter, inside it a shallow hipped field with three slots near the back
    R0, R1, R2, R3 = ring(0.0), ring(1.9), ring(2.05), ring(9.2)
    z0, z1, z2, z3 = g + H + 0.02, g + H + 0.38, g + H + 0.80, g + H + 1.55
    m.prism("bplain", lc(R0), z0, z1, tile=8.0, top=False, bottom=True)
    for i in range(4):
        k = (i + 1) % 4
        m.quad("bplain", P(R0[i], z1), P(R0[k], z1), P(R1[k], z2), P(R1[i], z2), tile=8.0)
        m.quad("bdark", P(R1[i], z2 - 0.05), P(R1[k], z2 - 0.05), P(R2[k], z2 - 0.05), P(R2[i], z2 - 0.05), tile=4.0)
        m.quad("bplain", P(R2[i], z2), P(R2[k], z2), P(R3[k], z3), P(R3[i], z3), tile=8.0)
        for a, b, w in ((R1, R1, 1), (R2, R2, 0)):
            m.quad(
                "bplain",
                *(
                    (P(a[i], z2 - 0.05), P(a[k], z2 - 0.05), P(a[k], z2), P(a[i], z2))
                    if w == 0
                    else (P(a[k], z2 - 0.05), P(a[i], z2 - 0.05), P(a[i], z2), P(a[k], z2))
                ),
                tile=8.0,
            )
    m.prism("bplain", lc(R3), z3 - 0.01, z3 + 0.01, tile=8.0)
    e, nb = t[1], np.array([-t[1][1], t[1][0]])
    bk = HALL[0]
    zr = lambda q: (
        z2 + (z3 - z2) * min(1.0, (min(abs((q - HALL[i]) @ np.array([-t[i][1], t[i][0]])) for i in range(4)) - 2.05) / 7.15)
    )  # from the back corner along the back edge; the field's height there
    for w in (4.2, 5.7, 7.2):
        a = bk + e * 12.2 - nb * w * 1.0
        b = bk + e * 18.8 - nb * w
        za = zr((a + b) / 2)
        m.prism("bdark", lc(np.array([a - nb * 0.16, b - nb * 0.16, b + nb * 0.16, a + nb * 0.16])), za - 0.05, za + 0.10, tile=4.0)


def cabins(B, m):
    d = _u(HALL[1], HALL[2])
    o = np.array([d[1], -d[0]])
    for c, l, w, h in CABINS:
        c = np.asarray(c, float)
        g = B.ground(*B.local(c[None])[0])
        q = lambda s, v: c + d * s + o * v
        R = lambda e: B.local(
            np.array([q(-l / 2 - e, w / 2 + e), q(l / 2 + e, w / 2 + e), q(l / 2 + e, -w / 2 - e), q(-l / 2 - e, -w / 2 - e)])
        )
        m.prism("bbase", R(-0.08), g - 0.3, g + 0.14)
        m.prism("bplain", R(0.0), g + 0.14, g + h, tile=3.0, top=False)
        m.prism("bheli_r", R(0.09), g + h, g + h + 0.14, tile=3.0, top=False, bottom=True)
        m.prism("bplain", R(0.09), g + h + 0.12, g + h + 0.145, tile=3.0)
        for s0, s1, z0, z1 in ((-2.45, -1.6, 0.16, 2.15), (-0.9, 0.2, 1.05, 2.0), (1.3, 2.4, 1.05, 2.0)):
            m.prism(
                "bwalld",
                B.local(np.array([q(s0, w / 2), q(s1, w / 2), q(s1, w / 2 + 0.03), q(s0, w / 2 + 0.03)])),
                g + z0,
                g + z1,
                tile=3.0,
            )


# ---- the helicopter: x forward from the rotor's mast, y left, z up from the ground
BODY = [
    (4.42, 1.28, 0.03, 0.03),
    (4.34, 1.28, 0.22, 0.19),
    (4.10, 1.30, 0.46, 0.38),
    (3.65, 1.38, 0.74, 0.60),
    (3.05, 1.52, 0.94, 0.84),
    (2.35, 1.64, 1.04, 1.00),
    (1.4, 1.68, 1.07, 1.05),
    (0.2, 1.68, 1.07, 1.06),
    (-1.0, 1.70, 1.05, 1.04),
    (-1.9, 1.80, 0.93, 0.92),
    (-2.7, 1.96, 0.70, 0.72),
    (-3.5, 2.12, 0.47, 0.52),
    (-4.6, 2.24, 0.34, 0.38),
    (-6.0, 2.34, 0.26, 0.30),
    (-7.6, 2.44, 0.18, 0.24),
    (-8.1, 2.47, 0.10, 0.20),
]
COWL = [
    (1.75, 2.72, 0.05, 0.04),
    (1.45, 2.78, 0.42, 0.20),
    (0.8, 2.86, 0.66, 0.42),
    (0.0, 2.92, 0.74, 0.50),
    (-1.2, 2.92, 0.74, 0.48),
    (-2.2, 2.80, 0.60, 0.42),
    (-3.0, 2.62, 0.36, 0.30),
    (-3.5, 2.50, 0.12, 0.14),
]


def _loft(S, n=28, p=2.5):
    a = np.linspace(0, 2 * np.pi, n + 1)
    ca, sa = np.cos(a), np.sin(a)
    k = 2 / p
    y, z = np.sign(sa) * np.abs(sa) ** k, -np.sign(ca) * np.abs(ca) ** k
    S = np.asarray(S, float)  # the seam runs along the belly
    return np.stack([np.repeat(S[:, :1], n + 1, 1), S[:, 2:3] * y, S[:, 1:2] + S[:, 3:4] * z], -1)


def tex_body(png, Image, ImageDraw):
    """the hull unrolled: along = nose to tail, across = round from the belly over the left side and the roof to the belly again; white above a dark blue belly, light blue sweep to the tail"""
    W_, H_ = 1024, 512
    S = np.asarray(BODY)
    im = Image.new("RGB", (W_, H_), (236, 239, 241))
    d = ImageDraw.Draw(im)
    X = lambda x: float((S[0, 0] - x) / (S[0, 0] - S[-1, 0]) * W_)

    def V(x, zz):  # height above the ground -> how far round the section
        i = np.interp(-x, -S[:, 0], np.arange(len(S)))
        c, h = (np.interp(i, np.arange(len(S)), S[:, k]) for k in (1, 3))
        r = np.clip((zz - c) / h, -1, 1)
        w = np.sign(r) * abs(r) ** (2.5 / 2)
        return float(np.arccos(-w) / (2 * np.pi) * H_)

    both = lambda P, c: [d.polygon([(X(x), v if s else H_ - v) for x, z in P for v in (V(x, z),)], fill=c) for s in (0, 1)]
    xs = np.linspace(4.42, -8.1, 90)
    low = lambda x: float(np.interp(-x, [-4.42, -3.4, -1.5, 1.8, 3.2, 8.1], [1.28, 1.22, 1.10, 1.32, 1.86, 2.36]))
    hi = lambda x: low(x) + float(np.interp(-x, [-4.4, 0, 3.0, 8.1], [0.05, 0.10, 0.26, 0.55]))
    both([(x, hi(x)) for x in xs] + [(x, -1) for x in xs[::-1]], (120, 190, 214))
    both([(x, low(x)) for x in xs] + [(x, -1) for x in xs[::-1]], (24, 40, 78))
    g, gl = (20, 26, 32), (44, 58, 68)
    both([(3.92, 1.60), (3.35, 1.52), (2.55, 1.62), (2.50, 2.42), (2.95, 2.22), (3.45, 1.98)], g)
    d.polygon(
        [
            (X(3.95), H_ / 2 - 26),
            (X(3.95), H_ / 2 + 26),
            (X(3.0), H_ / 2 + 60),
            (X(2.75), H_ / 2 + 52),
            (X(2.75), H_ / 2 - 52),
            (X(3.0), H_ / 2 - 60),
        ],
        fill=g,
    )
    for a, b in ((2.30, 1.50), (1.30, 0.62), (0.46, -0.62)):
        both([(a, 1.62), (b, 1.62), (b, 2.28), (a, 2.28)], g)
        both([(a - 0.08, 2.02), (b + 0.08, 2.02), (b + 0.08, 2.22), (a - 0.08, 2.22)], gl)
    for x in (2.42, 1.40, -0.78):
        both([(x + 0.012, 0.8), (x - 0.012, 0.8), (x - 0.012, 2.4), (x + 0.012, 2.4)], (150, 158, 166))
    return png(im)


def materials(w, tx, png, Image, ImageDraw):
    return {
        "bheli": w.material("Bld_Helicopter", (1, 1, 1), 0.28, tex=w.texture(tex_body(png, Image, ImageDraw))),
        "bheli_b": w.material("Bld_Helicopter_Blue", (0.012, 0.025, 0.08), 0.3),
        "bheli_r": w.material("Bld_Cabin_Edge", (0.62, 0.20, 0.17), 0.7),
    }


def helicopter(B, m):
    h = np.asarray(PAD["hub"], float)
    f = np.asarray(PAD["nose"], float)
    f /= np.linalg.norm(f)
    s = np.array([-f[1], f[0]])
    g = B.ground(*B.local(h[None])[0]) + 0.0

    def T(P):
        P = np.asarray(P, float)
        q = P.reshape(-1, 3)
        xy = B.local(h + q[:, :1] * f + q[:, 1:2] * s)
        return np.c_[xy, q[:, 2] + g].reshape(P.shape)

    hand = np.sign(np.linalg.det(np.array([T([1, 0, 0])[:2] - T([0, 0, 0])[:2], T([0, 1, 0])[:2] - T([0, 0, 0])[:2]])))

    def skin(key, S, uv=True, n=28):
        P = _loft(S, n)
        X = np.asarray(S)[:, 0]
        u = np.repeat(((X[0] - X) / (X[0] - X[-1]))[:, None], n + 1, 1)
        v = np.repeat(np.linspace(0, 1, n + 1)[None], len(X), 0)
        m.grid(key, T(P), np.stack([u, v], -1), flip=hand > 0)

    def plate(key, P2, y0, y1):  # a flat piece seen from the side: (x, z) outline between y0 and y1
        P2 = np.asarray(P2, float)
        a = 0.5 * np.sum(P2[:, 0] * np.roll(P2[:, 1], -1) - np.roll(P2[:, 0], -1) * P2[:, 1])
        P2 = P2 if a > 0 else P2[::-1]
        k = len(P2)
        c = P2.mean(0)
        for y, sg in ((y1, 1), (y0, -1)):
            for i in range(k):
                a_, b_ = P2[i], P2[(i + 1) % k]
                tri = [(*c[:1], y, c[1]), (a_[0], y, a_[1]), (b_[0], y, b_[1])]
                tri = T(tri if (sg < 0) == (hand > 0) else tri[::-1])
                nn = np.cross(tri[1] - tri[0], tri[2] - tri[0])
                nn /= np.linalg.norm(nn) + 1e-12
                m.add(key, tri, np.repeat(nn[None], 3, 0), np.zeros((3, 2)), [[0, 1, 2]])
        for i in range(k):
            a_, b_ = P2[i], P2[(i + 1) % k]
            q = T([(a_[0], y1, a_[1]), (a_[0], y0, a_[1]), (b_[0], y0, b_[1]), (b_[0], y1, b_[1])])
            m.quad(key, *(q if hand < 0 else q[::-1]), tile=1.0)

    skin("bheli", BODY)
    skin("bplain", COWL, n=20)
    plate("bheli_b", [(-7.0, 2.05), (-8.95, 1.85), (-9.45, 2.15), (-9.25, 3.0), (-8.6, 3.25), (-7.6, 2.95), (-7.0, 2.72)], -0.17, 0.17)
    plate("bheli_b", [(-8.1, 2.9), (-9.30, 2.8), (-10.05, 4.75), (-9.45, 4.80)], -0.07, 0.07)
    a = np.linspace(0, 2 * np.pi, 25)[:-1]
    plate("bplain", np.c_[-8.35 + 0.60 * np.cos(a), 2.52 + 0.60 * np.sin(a)], -0.185, 0.185)
    plate("bdark", np.c_[-8.35 + 0.52 * np.cos(a), 2.52 + 0.52 * np.sin(a)], -0.195, 0.195)
    plate("bsteel2", np.c_[-8.35 + 0.13 * np.cos(a), 2.52 + 0.13 * np.sin(a)], -0.215, 0.215)
    for k in range(5):
        c, d_ = np.cos(k * 2 * np.pi / 5), np.sin(k * 2 * np.pi / 5)
        e = np.array([-d_, c]) * 0.045
        plate(
            "bsteel2",
            [
                (-8.35 + c * 0.1 + e[0], 2.52 + d_ * 0.1 + e[1]),
                (-8.35 + c * 0.5 + e[0], 2.52 + d_ * 0.5 + e[1]),
                (-8.35 + c * 0.5 - e[0], 2.52 + d_ * 0.5 - e[1]),
                (-8.35 + c * 0.1 - e[0], 2.52 + d_ * 0.1 - e[1]),
            ],
            -0.205,
            0.205,
        )

    def slab(key, P, z0, z1):
        m.prism(key, T([(x, y, 0) for x, y in P])[:, :2], g + z0, g + z1, tile=2.0, bottom=True)

    slab("bplain", [(-6.55, -1.55), (-7.10, -1.55), (-7.15, 1.55), (-6.60, 1.55)], 2.42, 2.49)
    [plate("bheli_b", [(-6.35, 2.15), (-7.35, 2.10), (-7.55, 2.95), (-6.95, 2.95)], y - 0.03, y + 0.03) for y in (-1.55, 1.55)]
    for sg in (-1, 1):
        plate("bheli_b", [(-0.2, 0.62), (-2.1, 0.72), (-2.0, 1.25), (-0.4, 1.25)], *sorted((sg * 0.78, sg * 1.18)))
    w_ = np.linspace(0, 2 * np.pi, 15)[:-1]
    for x, y, r, b in ((2.75, -0.14, 0.20, 0.10), (2.75, 0.14, 0.20, 0.10), (-1.15, -1.03, 0.29, 0.14), (-1.15, 1.03, 0.29, 0.14)):
        plate("bdark", np.c_[x + r * np.cos(w_), r + 0.01 + r * np.sin(w_)], y - b / 2, y + b / 2)
        plate("bplain", np.c_[x + r * 0.45 * np.cos(w_), r + 0.01 + r * 0.45 * np.sin(w_)], y - b / 2 - 0.01, y + b / 2 + 0.01)
    slab("bsteel2", [(2.70, -0.05), (2.80, -0.05), (2.80, 0.05), (2.70, 0.05)], 0.22, 0.95)
    [slab("bsteel2", [(-1.20, y - 0.05), (-1.10, y - 0.05), (-1.10, y + 0.05), (-1.20, y + 0.05)], 0.3, 0.8) for y in (-0.98, 0.98)]
    r_ = lambda r: [(r * np.cos(t), r * np.sin(t)) for t in w_]
    slab("bsteel", r_(0.17), 3.3, 3.95)
    slab("bplain", r_(0.42), 3.78, 3.98)
    slab("bsteel", r_(0.10), 3.9, 4.22)
    for k in range(5):  # five blades, their tips hang a little
        t = 0.35 + k * 2 * np.pi / 5
        c, d_ = np.cos(t), np.sin(t)
        R = np.array([0.3, 1.0, 2.6, 4.4, 6.3])
        z = 3.90 - 0.0088 * R**2
        hw = np.array([0.07, 0.19, 0.19, 0.19, 0.17])
        for i in range(4):
            for dz, up in ((0.035, True), (0.0, False)):
                q = [
                    (R[j] * c - e * hw[j] * d_, R[j] * d_ + e * hw[j] * c, z[j] + dz) for j, e in ((i, -1), (i + 1, -1), (i + 1, 1), (i, 1))
                ]
                q = T(q if up == (hand > 0) else q[::-1])
                m.quad("bsteel", *q, tile=2.0)


def build(B, m):
    hall(B, m)
    cabins(B, m)
    helicopter(B, m)
