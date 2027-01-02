"""The overhead gantries and the free-standing advertising panels round the lap.

Gantries: where the plan shows the permanent trusses; one leg on the left behind the wall, the beam reaching over the
track to its right edge, sleeved in the colours of the 2024 race weekend (track walk).
Panels: solid printed boxes, on the grass only. Used by kit_place.emit."""

import json
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
UP = np.array([0.0, 1.0, 0.0])
H0, BH, DEPTH, LEG_W, UNIT = 6.0, 2.2, 2.0, 2.6, 8.0  # clearance, beam height, beam depth, leg width (m); one lockup every 8 m

GANTRIES = [  # lap s, colour, metres from the track's centre to the leg's outer end (left) and to the beam's tip (right), or the two points themselves (working frame, not true metres); then the clearance where it is not H0
    (1160.5, "goldeng", 17.0, 10.6, 4.8),
    (1421.0, "goldeng", (-687.8, 330.1), (-657.1, 344.2)),
    (1780.0, "burgundyg/greenblend", 23.8, 9.0, 4.7),
    (2134.0, "greenwide/burgundyg", (-342.0, 251.0), (-314.0, 228.7), 5.0),  # pe_015, pe_031, pe_063, pe_085
    (2907.5, "yellow", 28.6, 9.7, 4.5),
    (4046.0, "lemon", 17.8, 11.6, 6.9),
    (4474.5, "lemon", 22.2, 10.3, 6.9),
    (5115.5, "evergreen", 20.5, 6.8, 4.6),
]  # pf_050, pg_070, ph_004, ph_053
BACKNAME = {2134.0: (2.8, 28.0)}  # one name on the back, from and to, metres from the leg (first practice 2024 from the air)
NAMES = {
    1421.0: (5, 4.6, None),
    1780.0: (1, 1.3, 26.3),
    4046.0: (2, 0.0, None),
    4474.5: (2, 0.0, None),
}  # how many names stand on the fabric and from where to where, metres from the leg (walk 226, 306, 752, 832 s); the rest of it is plain
PANELS = [  # lap s, side, metres out from the track edge, board, width, height: as they stood in April 2024 (walk seconds behind each)
    (1811.0, "R", 4.5, "theme_burgundy-p", 5.7, 1.15),
    (1885.0, "R", 4.0, "theme_burgundy-p", 5.7, 1.15),
    (1855.0, "L", 5.4, "theme_burgundy-p", 5.7, 1.15),  # 308-332
    (2191.0, "L", 6.6, "theme_sky-p", 4.4, 0.9),
    (2281.7, "R", 15.1, "theme_sky-p", 4.5, 1.1),
    (2503.0, "L", 3.0, "theme_navy-p", 1.8, 0.9),
    (2862.0, "R", 4.5, "theme_pzero-p", 5.4, 1.1),
    (2915.0, "R", 5.2, "theme_pzero-p", 5.4, 1.1),  # 448-460, 524-536
    (3619.0, "R", 5.0, "theme_lemon-p", 5.4, 1.1),
    (3727.0, "R", 5.0, "theme_lemon-p", 5.4, 1.1),
    (3845.0, "R", 4.0, "theme_lemon-p", 5.4, 1.1),
    (4213.0, "R", 4.0, "theme_lemon-p", 5.4, 1.1),  # 656-792
    (4053.0, "L", 2.2, "theme_drs-p", 1.2, 0.6),
    (4053.0, "R", 3.4, "theme_drs-p", 1.2, 0.6),
    (5294.0, "L", 1.9, "theme_drs-p", 1.2, 0.6),
    (4955.0, "R", 4.2, "theme_sky-p", 5.2, 1.1),  # 756
    (1460.0, "R", 22.0, "theme_sky-p", 5.2, 1.1),
    (1395.0, "R", 21.4, "theme_sky-p", 5.2, 1.1),
]  # 236-244

TWO_FACED = (4955.0,)

# the low two-sided boards on the grass before T1, plum with a red label: true metres, the way the line of cars runs there (degrees)
LOW = [(29.6, -201.6, -166.6), (-223.5, -261.9, -170.0), (-146.3, -220.0, -166.6), (374.05, -124.31, -166.8), (227.16, -157.13, -166.8)]

# the big two-sided boards standing in the infield: left end, right end (true metres, as the cars in front of it see them), front and back board, height
BIG = [
    ((-324.4, 142.5), (-313.6, 151.0), "goldeng", "greenblend", 2.75)
]  # behind the inside wall of T5 (walk 186-206 s, sprint from the air)


def big_board(acc, A, B, front, back, h, gap=1.7, z0=0.38):
    """two printed faces on a scaffold, 1.7 m apart, open at the ends and dark inside"""
    from marshal_posts import _box
    import frame as FR, board_themes as BT

    a, b = (np.array([p[0], float(FR.height(np.array([p]))[0]), -p[1]]) for p in (A, B))
    zg = max(a[1], b[1])
    r = (b - a) * [1, 0, 1]
    L_ = float(np.linalg.norm(r))
    r /= L_
    f = np.cross(UP, r)
    f = -f if np.cross(r, UP) @ f < 0 else f
    m = (a + b) / 2 * [1, 0, 1] + UP * zg
    at_ = lambda x, y, z: m + r * x + f * y + UP * z
    for k, col in ((1, front), (-1, back)):
        rk, fk = r * k, f * k
        c = m + fk * (gap / 2) + UP * z0
        _box(acc, f"gantryp_{col}", c, fk, rk, L_, 0.07, h)
        _face(acc, "gantryp_grey", c - fk * 0.04 + rk * L_ / 2, c - fk * 0.04 - rk * L_ / 2, 0.01, h - 0.01, -fk)
        if col == "greenblend":
            _face(acc, f"gantry_{col}", c + fk * 0.04 - rk * L_ / 2, c + fk * 0.04 + rk * L_ / 2, 0.0, h, fk)
            continue
        w0 = BT.THEMES[col][0] * h / 1.19
        cell = L_ / 2
        half = min(w0, cell) / 2
        u = 0.5 * (1 - 2 * half / w0)
        for q in (-0.5, 0.5):
            V = np.array([c + fk * 0.04 + rk * (q * cell + s * half) + UP * z for s, z in ((-1, 0), (1, 0), (1, h), (-1, h))])
            F = np.array([[0, 1, 2], [0, 2, 3]])
            F = F[:, [0, 2, 1]] if np.cross(V[1] - V[0], V[2] - V[0]) @ fk < 0 else F
            acc.add(f"gantry_{col}", V, np.array([fk] * 4), np.array([(u, 1), (1 - u, 1), (1 - u, 0), (u, 0)], float), F)
    n = 6
    for i in range(n + 1):
        x = (i / n - 0.5) * (L_ - 0.3)
        for y in (gap / 2 - 0.12, 0.12 - gap / 2):
            _box(acc, "gantryp_truss", at_(x, y, -0.8), f, r, 0.07, 0.07, 0.8 + z0 + h - 0.05)
            _box(acc, "gantry_foot", at_(x, y, -0.35), f, r, 0.42, 0.42, 0.43)
        for z in (z0 + 0.05, z0 + h / 2, z0 + h - 0.12):
            _box(acc, "gantryp_truss", at_(x, 0, z), f, r, 0.06, gap - 0.24, 0.06)
    for y in (gap / 2 - 0.12, 0.12 - gap / 2):
        for z in (0.16, z0 + h / 2, z0 + h - 0.12):
            _box(acc, "gantryp_truss", at_(0, y, z), f, r, L_ - 0.24, 0.05, 0.05)


def _frame():
    import ground as GND

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    return C, S, L / np.linalg.norm(L, axis=1, keepdims=True), np.array(N["roads"]["GP"]["width"], float)


def _to3(p, d=None):
    """working-frame point (and direction) -> glTF metres on the ground"""
    import frame as FR

    m = FR.to_m(np.array([p]))[0]
    g = np.array([m[0], float(FR.height(m[None])[0]), -m[1]])
    if d is None:
        return g
    e = FR.to_m(np.array([p + d]))[0] - m
    e /= np.linalg.norm(e)
    return g, np.array([e[0], 0.0, -e[1]])


def _face(acc, key, a, b, z0, z1, f, u=1.0):
    """an upright rectangle from a to b (a on the viewer's left), looking along f"""
    V = np.array([a + UP * z0, b + UP * z0, b + UP * z1, a + UP * z1])
    F = np.array([[0, 1, 2], [0, 2, 3]])
    if np.cross(V[1] - V[0], V[2] - V[0]) @ f < 0:
        F = F[:, [0, 2, 1]]
    acc.add(key, V, np.array([f] * 4), np.array([(0, 1), (u, 1), (u, 0), (0, 0)], float), F)


def _bar(acc, key, p, q, w):
    """a square bar from p to q"""
    d = (q - p) / np.linalg.norm(q - p)
    u = np.cross(d, UP)
    u /= np.linalg.norm(u)
    v = np.cross(u, d)
    R = [(u * i + v * j) * w / 2 for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    for a, b in zip(R, R[1:] + R[:1]):
        V = np.array([p + a, q + a, q + b, p + b])
        n = (a + b) / np.linalg.norm(a + b)
        F = np.array([[0, 1, 2], [0, 2, 3]])
        F = F[:, [0, 2, 1]] if np.cross(V[1] - V[0], V[2] - V[0]) @ n < 0 else F
        acc.add(key, V, np.array([n] * 4), np.array([(0, 0), (1, 0), (1, 0.1), (0, 0.1)], float), F)


BHS = {2134.0: 1.6}  # this one's beam is flatter than the others (first practice 2024 from the air, walk 382 s)
CLOSED = (1780.0, 2134.0)  # the gantry out of T7
SHUT_LEG = (2907.5,)  # this one's leg is a plain yellow box, closed on every side (sprint 2024 from the air)


def place():
    C, S, L, W = _frame()
    out = []
    for s, col, leg, tip, *h in GANTRIES:
        i = int(np.argmin(np.abs(S - s)))
        n = L[i]
        if not np.isscalar(leg):
            a, b = np.array(leg), np.array(tip)
            n = (a - b) / np.linalg.norm(a - b)
            a = a - n * LEG_W  # not square to the track (pe_083-086)
        else:
            a, b = C[i] + n * (leg - LEG_W), C[i] - n * tip
        out.append((s, col, a, b, n, np.array([n[1], -n[0]]), h[0] if h else H0))
    return out


def emit(acc):
    from marshal_posts import _box

    for s, col, leg, tip, n, t, h0_ in place():
        BH = BHS.get(s, globals()["BH"])
        col, back = (col.split("/") * 2)[:2]  # "front/back" where the two faces differ (ph_039: yellow from T15)
        a, ax = _to3(leg, -n)
        b = _to3(tip)
        f = np.cross(UP, ax)
        tw = _to3(leg, -t)[1]  # ax: over the track; f: towards the cars that come
        if f @ tw < 0:
            f = -f
        L_ = float(np.linalg.norm((b - a) * [1, 0, 1]))
        z = a[1]
        o = np.array([a[0], z, a[2]])
        D = f * DEPTH / 2
        top = h0_
        # beam: fabric on both long faces, plain underside, top and tip
        p0, p1 = o, o + ax * L_
        nu = lambda c: (
            1 if c in ("greenblend", "greenwide") else max(1, int(round(L_ / (__import__("board_themes").THEMES[c][0] * BH / 1.19 * 0.85))))
        )
        r_ = np.cross(UP, f)
        lo, hi = (p0, p1) if (p1 - p0) @ r_ > 0 else (p1, p0)
        if s in NAMES:
            n_, u0, u1 = NAMES[s]
            w0 = __import__("board_themes").THEMES[col][0] * BH / 1.19
            cell = ((u1 or L_) - u0) / n_
            half = min(w0, cell) / 2
            cut_ = 0.5 * (1 - 2 * half / w0)  # each name at its own proportions in the middle of its share
            for k in range(n_):
                m_ = o + ax * (u0 + cell * (k + 0.5))
                lo_, hi_ = (m_ - r_ * half, m_ + r_ * half)
                for a_, b_, D_, f_ in ((lo_, hi_, D, f), (hi_, lo_, -D, -f))[: 2 if back == col else 1]:
                    V = np.array([a_ + D_ + UP * top, b_ + D_ + UP * top, b_ + D_ + UP * (top + BH), a_ + D_ + UP * (top + BH)])
                    F = np.array([[0, 1, 2], [0, 2, 3]])
                    F = F[:, [0, 2, 1]] if np.cross(V[1] - V[0], V[2] - V[0]) @ f_ < 0 else F
                    acc.add(
                        f"gantry_{col}", V, np.array([f_] * 4), np.array([(cut_, 1), (1 - cut_, 1), (1 - cut_, 0), (cut_, 0)], float), F
                    )
            if back != col:
                _face(
                    acc, f"gantry_{back}", hi - D, lo - D, top, top + BH, -f, 1
                )  # seen from T4 and T5 this one is green, running over into blue (walk 186-210 s)
        else:
            _face(acc, f"gantry_{col}", lo + D, hi + D, top, top + BH, f, nu(col))
            if s in BACKNAME:
                u0, u1 = BACKNAME[s]
                w0 = __import__("board_themes").THEMES[back][0] * BH / 1.19
                half = min(w0, u1 - u0) / 2
                cut_ = 0.5 * (1 - 2 * half / w0)
                m_ = o + ax * (u0 + u1) / 2
                a_, b_ = m_ + r_ * half - D, m_ - r_ * half - D
                V = np.array([a_ + UP * top, b_ + UP * top, b_ + UP * (top + BH), a_ + UP * (top + BH)])
                F = np.array([[0, 1, 2], [0, 2, 3]])
                F = F[:, [0, 2, 1]] if np.cross(V[1] - V[0], V[2] - V[0]) @ -f < 0 else F
                acc.add(f"gantry_{back}", V, np.array([-f] * 4), np.array([(cut_, 1), (1 - cut_, 1), (1 - cut_, 0), (cut_, 0)], float), F)
            else:
                _face(
                    acc,
                    f"gantry_{back}" if back != "truss" else "gantryp_truss",
                    hi - D,
                    lo - D,
                    top,
                    top + BH,
                    -f,
                    nu(back) if back != "truss" else 1,
                )
        # an open lattice beam 2 m deep between the two fabric faces (the plan; its shadow on the road in pe_036, ph_053), not a solid box
        for c_, k_ in ((col, 1), (back, -1)):
            _box(acc, f"gantryp_{c_}", (p0 + p1) / 2 + UP * (top + 0.01) + f * k_ * (DEPTH / 2 - 0.035), f, r_, L_ + 0.02, 0.06, BH - 0.02)
        tip_ = (
            sorted(
                (col, back), key=lambda c: sum(int(__import__("board_themes").BACK.get(c, "#808080")[i : i + 2], 16) for i in (1, 3, 5))
            )[0]
            if s in CLOSED
            else None
        )
        for c_, k_ in (("dark" if tip_ else col, 0.25), ("dark" if tip_ else back, -0.25)):
            _box(
                acc, f"gantryp_{c_}", p1 - ax * 0.03 + UP * (top + 0.01) + f * (DEPTH - 0.14) * k_, f, r_, 0.06, DEPTH / 2 - 0.07, BH - 0.02
            )  # the closed tip, each half in its face's colour
        for k_ in (1, -1):
            _face(
                acc,
                "gantryp_dark",
                p0 + f * k_ * (DEPTH / 2 - 0.075),
                p1 + f * k_ * (DEPTH / 2 - 0.075),
                top + 0.015,
                top + BH - 0.015,
                -f * k_,
            )  # the sleeve's inside is dark on every one of them (walk 238, 758, 842, 970 s)
        _face(
            acc,
            "gantryp_dark",
            p1 - ax * 0.07 - f * (DEPTH / 2 - 0.08),
            p1 - ax * 0.07 + f * (DEPTH / 2 - 0.08),
            top + 0.015,
            top + BH - 0.015,
            -ax,
        )
        nb = max(4, int(round((L_ - 0.1) / DEPTH)))
        q_ = [o + ax * (0.05 + (L_ - 0.1) * k / nb) for k in range(nb + 1)]
        e_ = DEPTH / 2 - 0.10
        for z_ in (top + 0.03, top + BH - 0.11):
            for k in range(nb):
                u0, u1 = q_[k] + f * e_ * (-1) ** k, q_[k + 1] - f * e_ * (-1) ** k
                d_ = (u1 - u0) / np.linalg.norm(u1 - u0)
                _box(acc, "gantryp_truss", (u0 + u1) / 2 + UP * z_, np.cross(d_, UP), d_, float(np.linalg.norm(u1 - u0)), 0.22, 0.12)
                _box(acc, "gantryp_truss", q_[k] + UP * z_, ax, f, 2 * e_, 0.15, 0.10)
            for k_ in (1, -1):
                _box(acc, "gantryp_truss", (p0 + p1) / 2 + UP * z_ + f * k_ * e_, f, r_, L_ - 0.1, 0.26, 0.12)
        # leg: the same sleeve, plain, on a concrete foot
        q = o - ax * (LEG_W / 2)
        HL = top + BH
        e_ = DEPTH / 2 - 0.10
        w_ = LEG_W / 2 - 0.09
        for c_, k_ in (
            (col, 1),
            (back, -1),
        ):  # (sprint from the air) cloth on the two broad sides only; the narrow ones are open, a grey lattice in the dark between them
            _box(acc, f"gantryp_{c_}", q + f * k_ * (DEPTH / 2 - 0.03), f, r_, LEG_W, 0.06, HL)
            _face(
                acc,
                "gantryp_dark",
                q - ax * LEG_W / 2 + f * k_ * (DEPTH / 2 - 0.07),
                q + ax * LEG_W / 2 + f * k_ * (DEPTH / 2 - 0.07),
                0.02,
                HL - 0.02,
                -f * k_,
            )
            for j_ in (1, -1):
                _box(acc, "gantryp_truss", q + ax * j_ * w_ + f * k_ * e_, f, r_, 0.15, 0.15, HL)
        if s in SHUT_LEG:
            tip_ = col
        if (
            s in CLOSED + SHUT_LEG
        ):  # (first practice 2024 from the air) this leg is closed on every side: cloth outside, black towards the road
            _box(acc, f"gantryp_{tip_}", q - ax * (LEG_W / 2 - 0.03), ax, f, DEPTH - 0.02, 0.06, HL)
            _box(acc, "gantryp_dark" if s in CLOSED else f"gantryp_{col}", q + ax * (LEG_W / 2 - 0.05), ax, f, DEPTH - 0.14, 0.05, top)
            for z_ in np.arange(0.35, top - 0.1, 0.42):
                _box(
                    acc, "gantry_leg", q + ax * (LEG_W / 2 - 0.015) + UP * z_, ax, f, DEPTH - 0.16, 0.03, 0.035
                )  # the folds of the cloth that closes it
        nz = max(2, int(round(HL / 1.7)))
        zz = [0.45 + (HL - 0.60) * k / nz for k in range(nz + 1)]
        for j_ in (1, -1):
            for k, z_ in enumerate(zz):
                _box(acc, "gantryp_truss", q + ax * j_ * w_ + UP * z_, f, r_, 0.10, 2 * e_, 0.10)
                if k < nz:
                    _bar(
                        acc,
                        "gantryp_truss",
                        q + ax * j_ * w_ + f * e_ * (-1) ** k + UP * z_,
                        q + ax * j_ * w_ - f * e_ * (-1) ** k + UP * zz[k + 1],
                        0.10,
                    )
        _box(acc, "gantry_foot", q - UP * 0.1, f, r_, LEG_W + 0.3, DEPTH + 0.5, 0.5)
    start_gantry(acc)
    t1_boxes(acc)
    C, S, L, W = _frame()
    for s, side, d, board, w_, h_ in PANELS:
        i = int(np.argmin(np.abs(S - s)))
        sg = 1.0 if side == "L" else -1.0
        t = np.array([L[i][1], -L[i][0]])
        c, f = _to3(C[i] + sg * L[i] * (W[i] / 2 + d), -t + -sg * L[i] * 0.25)
        r = np.cross(UP, f)
        _box(acc, "brk_panel" if board == "plain" else "gantryq_" + board[6:-2], c - UP * 0.35, f, r, w_ + 0.02, 0.35, h_ + 0.38)
        lo, hi = c - r * w_ / 2 + f * 0.185, c + r * w_ / 2 + f * 0.185  # solid boxes standing on the grass (pg_065, pg_076)
        _face(acc, "gantryp_grey" if board == "plain" else f"board_{board}", lo, hi, 0.0, h_, f)
        if s in TWO_FACED:
            _face(acc, f"board_{board}", hi - f * 0.37, lo - f * 0.37, 0.0, h_, -f)  # printed on its back too (race 2024 from the air)
    for q in BIG:
        big_board(acc, *q)
    import frame as FR

    for x, y, a in LOW:
        f = -np.array([np.cos(np.radians(a)), 0.0, -np.sin(np.radians(a))])
        r = np.cross(UP, f)
        c = np.array([x, float(FR.height(np.array([[x, y]]))[0]), -y])
        _box(acc, "brk_stand", c - UP * 0.2, f, r, 1.77, 0.26, 0.96)
        for k in (1, -1):
            _face(acc, "board_theme_plum-p", c - r * k * 0.875 + f * k * 0.135, c + r * k * 0.875 + f * k * 0.135, 0.03, 0.75, f * k)


def start_gantry(acc):
    """the start gantry at s 212 (track walk 2024, 0-3 s and 1062-1077 s): a long LED screen towards the grid, a plum banner with
    a red panel at each end behind, 25 m from the pit wall's far side to behind the left wall, on two dark steel legs; under it a rail with the start-light
    panel just left of the track's middle and a grey camera box beside it. The panel is the node the game hangs its five start
    lamps on (Prop_StartLights_0): it has no lamps of its own."""
    from marshal_posts import _box

    C, S, L, W = _frame()
    i = int(np.argmin(np.abs(S - 212.0)))
    n = L[i]
    t = np.array([n[1], -n[0]])
    a, ax = _to3(C[i] - n * 11.4, n)
    L_ = 25.0
    f = np.cross(UP, ax)
    tw = _to3(C[i], -t)[1]
    if f @ tw < 0:
        f = -f
    z0, bh, dp = 6.95, 1.65, 0.95
    r_ = np.cross(UP, f)
    D = f * dp / 2
    g = _to3(C[i])[1]
    o = np.array([a[0], g, a[2]])
    p0, p1 = o, o + ax * L_
    u = lambda k: o + ax * k
    lo, hi = (p0, p1) if (p1 - p0) @ r_ > 0 else (p1, p0)
    _box(acc, "gantryp_led", (p0 + p1) / 2 + UP * z0, f, r_, L_, dp, bh)
    _face(acc, "gantry_led", lo + D + f * 0.012, hi + D + f * 0.012, z0 + 0.05, z0 + bh - 0.05, f, 1)
    _face(acc, "gantry_startback", hi - D - f * 0.012, lo - D - f * 0.012, z0 + 0.05, z0 + bh - 0.05, -f, 1)  # its back towards T1
    for k in (1.0, L_ - 0.35):  # dark steel legs, 0.7 m, on a concrete foot
        q = u(k)
        h0 = a[1] - g
        _box(acc, "gantry_leg", q + UP * h0, f, r_, 0.70, 0.62, z0 + 0.10 - h0)
        _box(acc, "gantry_foot", q + UP * (h0 - 0.1), f, r_, 1.3, 1.3, 0.32)
    # the rail under the screen with its hangers, the panel a little right of the middle, the grey box beside it (walk 2024, 0-3 s)
    for y in (-0.22, 0.22):
        _box(acc, "brk_stand", u(7.8) + f * y + UP * (z0 - 0.50), f, r_, 13.2, 0.07, 0.07)
    for k in np.arange(1.25, 14.5, 1.88):
        for y in (-0.22, 0.22):
            _box(acc, "brk_stand", u(k) + f * y + UP * (z0 - 0.50), f, r_, 0.06, 0.06, 0.52)
    for k in (9.3, 10.5, 11.7, 8.55, 7.55):
        _box(acc, "brk_stand", u(k) + UP * (z0 - 1.12), f, r_, 0.06, 0.06, 0.64)
    _box(acc, "gantryp_grey", u(9.7) + UP * (z0 - 1.17), f, r_, 5.0, 0.10, 0.07)
    _box(acc, "StartLights_0", u(10.5) + f * 0.2 + UP * (z0 - 2.36), f, r_, 2.8, 0.30, 1.18)
    _box(acc, "gantryp_grey", u(8.05) + UP * (z0 - 2.18), f, r_, 1.42, 0.35, 0.98)


T1_BOXES = []  # the two dark boxes behind T1's outside wall stood there in 2026; the 2024 walk (102-114 s) has only the sunshades


def t1_boxes(acc):
    """the two dark boxes on posts behind T1's outside wall (pd_020-028; read off against the wall in five pictures each, within 1 m along it; the big one is a green cabin with an open front)"""
    from marshal_posts import _box

    for p, look, w_, d_, z_, h_ in T1_BOXES:
        c, f = _to3(np.array(p), np.array(look) - np.array(p))
        r = np.cross(UP, f)
        _box(acc, "marshal_pit_screen" if d_ < 1 else "marshal_pit_green", c + UP * z_, f, r, w_, d_, h_)
        if d_ > 1:
            _box(acc, "marshal_pit_screen", c + f * d_ / 2 + UP * (z_ + 0.12), f, r, w_ - 0.24, 0.03, h_ - 0.24)
        for k in (-1, 1):
            _box(acc, "marshal_pit_screen", c + r * k * w_ * 0.35 - UP * 0.2, f, r, 0.09, 0.09, z_ + 0.3)
