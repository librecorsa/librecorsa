"""Things at the wall and on the bank round T14 and T15 (from the 2024 track walk, 904-932 s): the two marshals' corners at the wall's openings with their
round numbered signs, the small white shelter and the site toilet behind the wall, the dark gabled tent and the camera's mesh screen on the bank's crest."""

import numpy as np
from raceweek import Obj

NS = 12  # cells in the strip of post signs


def corner(O, c, deg, n, sign, screen=None):
    """at an opening in the wall: the round sign with the post's number and two number plates on the fence, braced posts; x along the wall, y+ = away from the track"""
    o = O(c, deg)
    o.beam("dark", (-1.7, 0.16, 0), (-1.7, 0.16, 3.0), 0.10)
    o.beam("dark", (1.7, 0.16, 0), (1.7, 0.16, 3.0), 0.10)
    o.beam("dark", (-1.7, 0.20, 1.15), (-0.35, 0.20, 2.95), 0.07)
    o.beam("dark", (1.7, 0.20, 1.15), (0.35, 0.20, 2.95), 0.07)
    o.beam("dark", (-1.7, 0.16, 2.95), (1.7, 0.16, 2.95), 0.07)
    a = np.linspace(0, 2 * np.pi, 25)[:-1]
    R = [(-0.55 + 0.47 * np.cos(t), 0.02, 2.35 + 0.40 * np.sin(t)) for t in a]
    uv = [((i_ + 0.5 + 0.5 * np.cos(t) * s_) / NS, 0.5 - 0.5 * np.sin(t)) for i_, s_ in ((sign, n),) for t in a]
    o.face("white", R, (-0.55, 1, 2.35), key="bmpsign", uv=uv)
    o.face("grey", [(x, 0.06, z) for x, _, z in R], (-0.55, -1, 2.35))
    for x in (0.30, 0.84):
        o.box("white", x - 0.24, x + 0.24, 0.02, 0.05, 2.08, 2.62, bottom=True)
        o.face("dark", [(x - 0.05, 0.012, 2.18), (x + 0.06, 0.012, 2.18), (x + 0.06, 0.012, 2.52), (x - 0.05, 0.012, 2.52)], (x, 1, 2.35))
    if screen:
        s = O(screen, deg)
        s.beam("dark", (0, 0, -0.2), (0, 0, 1.6), 0.10)
        s.beam("dark", (-0.35, 0, 0.02), (0.35, 0, 0.02), 0.08)
        s.box("black", -0.55, 0.55, -0.10, 0.10, 1.55, 2.40, bottom=True)
        s.face("glass", [(-0.48, -0.108, 1.63), (0.48, -0.108, 1.63), (0.48, -0.108, 2.33), (-0.48, -0.108, 2.33)], (0, 1, 2))


def shelter(O, c, deg):
    """a white flat roof on four thin posts, a waist-high white panel to the track, a table and two chairs under it"""
    o = O(c, deg)
    for x in (-1.5, 1.5):
        for y in (-1.0, 1.0):
            o.beam("white", (x, y, -0.3), (x, y, 2.38 + 0.10 * (y < 0)), 0.06)
    o.face("white", [(-1.8, -1.3, 2.52), (1.8, -1.3, 2.52), (1.8, 1.3, 2.38), (-1.8, 1.3, 2.38)], (0, 0, 1.5))
    o.face("offwhite", [(-1.8, -1.3, 2.43), (1.8, -1.3, 2.43), (1.8, 1.3, 2.29), (-1.8, 1.3, 2.29)], (0, 0, 9))
    for A, B in (
        ((-1.8, -1.3, 2.43), (1.8, -1.3, 2.43)),
        ((1.8, 1.3, 2.29), (-1.8, 1.3, 2.29)),
        ((-1.8, 1.3, 2.29), (-1.8, -1.3, 2.43)),
        ((1.8, -1.3, 2.43), (1.8, 1.3, 2.29)),
    ):
        o.face("white", [A, B, (*B[:2], B[2] + 0.09), (*A[:2], A[2] + 0.09)], (0, 0, 2.4))
    for x in (-1.5, -0.5, 0.5, 1.5):
        o.beam("white", (x, -1.02, 0.1), (x, -1.02, 1.1), 0.035)
    for z in (0.12, 0.6, 1.1):
        o.beam("white", (-1.5, -1.02, z), (1.5, -1.02, z), 0.035)
    o.box("offwhite", -0.9, 0.9, 0.05, 0.65, 0.70, 0.75, bottom=True)
    [o.beam("steel", (x, y, 0), (x, y, 0.70), 0.04) for x in (-0.8, 0.8) for y in (0.12, 0.58)]
    for x in (-0.45, 0.45):
        o.box("blue", x - 0.22, x + 0.22, 0.75, 1.17, 0.42, 0.46, bottom=True)
        o.box("blue", x - 0.22, x + 0.22, 1.13, 1.17, 0.46, 0.86, bottom=True)
        [o.beam("steel", (x + i, y, 0), (x + i, y, 0.42), 0.03) for i in (-0.19, 0.19) for y in (0.78, 1.14)]


def toilet(O, c, deg):
    """a site toilet: off-white walls with grey panels, a door, a rounded white roof"""
    o = O(c, deg)
    o.box("grey", -0.60, 0.60, -0.60, 0.60, 0.02, 0.16, bottom=True)
    o.box("offwhite", -0.56, 0.56, -0.56, 0.56, 0.16, 2.06)
    o.box("white", -0.62, 0.62, -0.62, 0.62, 2.06, 2.14, bottom=True)
    P = [(-0.60, 2.14), (-0.42, 2.27), (-0.15, 2.34), (0.15, 2.34), (0.42, 2.27), (0.60, 2.14)]
    for (xa, za), (xb, zb) in zip(P, P[1:]):
        o.face("white", [(xa, -0.60, za), (xb, -0.60, zb), (xb, 0.60, zb), (xa, 0.60, za)], (0, 0, 1.0))
    for y in (-0.60, 0.60):
        o.face("white", [(x, y, z) for x, z in P], (0, 0, 2.2))
    for s in (-1, 1):
        o.face("grey", [(-0.42, s * 0.565, 0.35), (0.42, s * 0.565, 0.35), (0.42, s * 0.565, 1.80), (-0.42, s * 0.565, 1.80)], (0, 0, 1))
        o.face("grey", [(s * 0.565, -0.42, 0.35), (s * 0.565, 0.42, 0.35), (s * 0.565, 0.42, 1.80), (s * 0.565, -0.42, 1.80)], (0, 0, 1))
    o.face("offwhite", [(0.572, -0.36, 0.20), (0.572, 0.36, 0.20), (0.572, 0.36, 1.95), (0.572, -0.36, 1.95)], (0, 0, 1))
    o.box("dark", 0.57, 0.61, 0.22, 0.30, 1.0, 1.12, bottom=True)
    o.beam("grey", (-0.42, -0.42, 2.1), (-0.42, -0.42, 2.62), 0.09)


def arrow(O, c, deg, side=1):
    """a white board on the fence with a black arrow that turns (side 1: to the right), for the cars that come"""
    o = O(c, deg)
    o.box("white", -0.03, 0.03, -0.56, 0.56, 2.12, 2.96, bottom=True)
    [o.beam("dark", (0.06, y, 0.8), (0.06, y, 2.96), 0.05) for y in (-0.42, 0.42)]
    f = lambda *q: o.face("black", [(-0.036, y * side, z) for y, z in q], (1, 0, 2.5))
    f((0.36, 2.30), (0.27, 2.30), (0.27, 2.60), (0.36, 2.60))
    f((0.36, 2.56), (0.36, 2.65), (-0.16, 2.65), (-0.16, 2.56))
    f((-0.14, 2.74), (-0.40, 2.605), (-0.14, 2.47))


def sunshade(O, c, deg):
    """a square white sunshade, a shallow pyramid with a small cap on a mast, a hand's width of cloth hanging at its edge, a folding table and two chairs under it"""
    o = O(c, deg)
    a, z0, z1, h = 1.50, 2.42, 2.80, 0.07
    o.beam("steel", (0, 0, -0.1), (0, 0, 2.90), 0.05)
    o.box("grey", -0.45, 0.45, -0.45, 0.45, 0.0, 0.10)
    K = [(-a, -a), (a, -a), (a, a), (-a, a)]
    for (xa, ya), (xb, yb) in zip(K, K[1:] + K[:1]):
        o.face("white", [(xa, ya, z0), (xb, yb, z0), (xb * 0.12, yb * 0.12, z1), (xa * 0.12, ya * 0.12, z1)], (0, 0, 1.0))
        o.face(
            "grey",
            [(xa, ya, z0 - 0.01), (xb, yb, z0 - 0.01), (xb * 0.12, yb * 0.12, z1 - 0.02), (xa * 0.12, ya * 0.12, z1 - 0.02)],
            (0, 0, 9.0),
        )
        o.face("white", [(xa, ya, z0 - h), (xb, yb, z0 - h), (xb, yb, z0), (xa, ya, z0)], (0, 0, z0))
        o.face("grey", [(xa, ya, z0 - h), (xb, yb, z0 - h), (xb, yb, z0), (xa, ya, z0)], ((xa + xb) * 1.5, (ya + yb) * 1.5, z0))
        o.beam("steel", (xa * 0.98, ya * 0.98, z0 - 0.02), (0, 0, z1 - 0.06), 0.025)
        o.face("white", [(xa * 0.22, ya * 0.22, z1 - 0.02), (xb * 0.22, yb * 0.22, z1 - 0.02), (0, 0, z1 + 0.10)], (0, 0, 1.0))
    o.box("offwhite", 0.5, 1.3, -0.35, 0.35, 0.70, 0.74, bottom=True)
    [o.beam("steel", (x, y, 0), (x, y, 0.70), 0.035) for x in (0.56, 1.24) for y in (-0.29, 0.29)]
    for x, y in ((0.55, 0.8), (1.2, -0.8)):
        o.box("blue", x - 0.21, x + 0.21, y - 0.21, y + 0.21, 0.42, 0.46, bottom=True)
        o.box("blue", x - 0.21, x + 0.21, y + 0.17 * np.sign(y), y + 0.21 * np.sign(y), 0.46, 0.86, bottom=True)
        [o.beam("steel", (x + i, y + j, 0), (x + i, y + j, 0.42), 0.03) for i in (-0.18, 0.18) for j in (-0.18, 0.18)]


def campole(O, c, deg, side=1, h=6.0):
    """a grey pole behind the wall with a camera on a short arm over the track side and a small box lower down; x along the wall, side: where the track is (+1 left of x)"""
    o = O(c, deg)
    o.box("grey", -0.20, 0.20, -0.20, 0.20, -0.1, 0.10)
    o.beam("grey", (0, 0, 0), (0, 0, h), 0.13)
    o.beam("grey", (0, 0, h - 0.12), (0, side * 0.62, h - 0.04), 0.06)
    o.box(
        "white", -0.11, 0.11, side * 0.55 - 0.07, side * 0.55 + 0.21 * side + 0.07, h - 0.20, h - 0.02, bottom=True
    ) if side > 0 else o.box("white", -0.11, 0.11, -0.83, -0.48, h - 0.20, h - 0.02, bottom=True)
    o.beam("black", (0, side * 0.66, h - 0.20), (0, side * 0.66, h - 0.30), 0.12)
    o.box("grey", -0.13, 0.13, -0.10 - side * 0.12, 0.10 - side * 0.12, 1.35, 1.85, bottom=True)


def screenpost(O, c, deg):
    """the marshals' light panel on its own post, its face to the cars that come (-x)"""
    o = O(c, deg)
    o.box("grey", -0.28, 0.28, -0.28, 0.28, -0.1, 0.08)
    o.beam("dark", (0, 0, 0), (0, 0, 1.75), 0.10)
    o.box("black", -0.09, 0.11, -0.56, 0.56, 1.68, 2.56, bottom=True)
    o.face("glass", [(-0.098, -0.46, 1.78), (-0.098, 0.46, 1.78), (-0.098, 0.46, 2.46), (-0.098, -0.46, 2.46)], (1, 0, 2.1))


def post16(O, c, deg):
    """the end of the fence at T16's outside (walk 976-981 s): a round sign with the post's number to the cars that come, two braces, a horn and a warning light over it; x along the wall, y+ = the track"""
    o = O(c, deg)
    a = np.linspace(0, 2 * np.pi, 25)[:-1]
    y0, z0, r = -0.02, 2.30, 0.42
    R = [(-0.10, y0 + r * np.cos(t), z0 + r * np.sin(t)) for t in a]
    uv = [((2 + 0.5 - 0.5 * np.cos(t)) / NS, 0.5 - 0.5 * np.sin(t)) for t in a]
    o.face("white", R, (1, y0, z0), key="bmpsign", uv=uv)
    o.face("grey", [(-0.07, y, z) for _, y, z in R], (-1, y0, z0))
    o.beam("dark", (0, 0, 0), (0, 0, 3.05), 0.10)
    o.beam("dark", (-0.05, 0, 1.15), (-1.9, 0, 3.0), 0.07)
    o.beam("dark", (-0.05, 0, 0.1), (-0.05, -0.9, 0.05), 0.06)
    o.beam("dark", (0, -0.9, 0.05), (0, 0, 2.2), 0.06)
    o.beam("steel", (0, 0, 3.05), (0, 0.42, 3.34), 0.06)
    o.box("white", -0.10, 0.10, 0.34, 0.54, 3.34, 3.62, bottom=True)
    o.box("lamp", -0.08, 0.08, 0.36, 0.52, 3.62, 3.76)
    o.box("grey", -0.42, -0.12, -0.24, 0.04, 1.42, 1.66, bottom=True)


def lookout(O, c, deg):
    """the marshals' lookout behind the wall (walk 972-978 s): a scaffold with a plank floor two metres up, a rail round it, a flat pale roof on four posts, a ladder at the back; x along the wall, y+ = the track"""
    o = O(c, deg)
    a, b, f, h = 1.25, 0.95, 1.95, 4.15
    C = [(-a, -b), (a, -b), (a, b), (-a, b)]
    for x, y in C:
        o.box("grey", x - 0.14, x + 0.14, y - 0.14, y + 0.14, -0.1, 0.05)
        o.beam("dark", (x, y, 0), (x, y, h), 0.06)
    for (xa, ya), (xb, yb) in zip(C, C[1:] + C[:1]):
        for z in (f - 0.06, f + 0.55, f + 1.05, h - 0.05):
            o.beam("dark", (xa, ya, z), (xb, yb, z), 0.045)
        o.beam("dark", (xa, ya, 0.12), (xb, yb, f - 0.10), 0.04)
    o.box("wood", -a - 0.06, a + 0.06, -b - 0.06, b + 0.06, f, f + 0.05, bottom=True)
    o.box("grey", -a, a, b - 0.015, b + 0.015, f + 0.08, f + 0.52, bottom=True)
    o.box("offwhite", -a - 0.30, a + 0.30, -b - 0.28, b + 0.32, h, h + 0.08, bottom=True)
    for x in (-0.2, 0.2):
        o.beam("steel", (x, -b - 0.55, 0), (x, -b - 0.04, f + 0.9), 0.04)
    for k in range(1, 9):
        t_ = k / 9
        z = t_ * (f + 0.9)
        y = -b - 0.55 + 0.51 * t_
        o.beam("steel", (-0.2, y, z), (0.2, y, z), 0.028)
    o.box("dark", 0.25, 0.75, -0.35, 0.15, f + 0.05, f + 0.50, bottom=True)


def speaker(O, c, deg, h=4.4):
    """a thin pole behind the wall with a white loudspeaker box at its top, turned a little down to the track, and a small one the other way (walk 206-214 s); x along the wall, y+ = away from the track"""
    o = O(c, deg)
    o.box("grey", -0.18, 0.18, -0.18, 0.18, -0.1, 0.08)
    o.beam("grey", (0, 0, 0), (0, 0, h), 0.08)
    o.box("white", -0.27, 0.27, -0.36, -0.04, h - 0.10, h + 0.46, bottom=True)
    o.box("dark", -0.21, 0.21, -0.37, -0.36, h - 0.03, h + 0.39)
    o.box("white", 0.06, 0.30, 0.02, 0.26, h - 0.62, h - 0.28, bottom=True)


def rod(o, col, x, y, r, z0, z1, n=14):
    """a round upright with a flat cap"""
    a = np.linspace(0, 2 * np.pi, n + 1)
    R = lambda k, z: (x + r * np.cos(a[k]), y + r * np.sin(a[k]), z)
    for k in range(n):
        o.face(col, [R(k, z0), R(k + 1, z0), R(k + 1, z1), R(k, z1)], (x, y, (z0 + z1) / 2))
    o.face(col, [R(k, z1) for k in range(n)], (x, y, z0))


def prism(o, col, Q, z0, z1, bottom=False, top=None):
    """a flat outline pushed up from z0 to z1"""
    Q = [tuple(map(float, q)) for q in Q]
    c = (*np.mean(Q, axis=0), (z0 + z1) / 2)
    for a, b in zip(Q, Q[1:] + Q[:1]):
        o.face(col, [(*a, z0), (*b, z0), (*b, z1), (*a, z1)], c)
    o.face(top or col, [(*q, z1) for q in Q], c)
    if bottom:
        o.face(col, [(*q, z0) for q in Q], c)


def timing(O, c, deg):
    """the running order's tower inside T6 (walk 206-230 s, the sprint from the air, satellite picture): three round grey columns at the corners of a triangle on a pale slab with cut corners, a deep grey plate beam from column to column, open at the top, a gap, then a three-sided dark light panel held by a short arm at every row, one pipe down to the slab; y- = the face the cars from T4 see"""
    o = O(c, deg)
    H, L, z0, z1 = 13.2, 4.2, 1.35, 10.55
    r = L / 3**0.5
    A = np.radians([-150.0, -30.0, 90.0])
    D = [np.array([np.cos(a), np.sin(a)]) for a in A]
    T = [np.array([-d[1], d[0]]) for d in D]
    K = [d * r for d in D]
    prism(o, "offwhite", [q for d, t in zip(D, T) for q in (d * (r + 1.5) - t * 0.42, d * (r + 1.5) + t * 0.42)], -0.5, 0.16)
    for d, t, k in zip(D, T, K):
        rod(o, "steel", *k, 0.21, 0.16, H)
        o.box("dark", k[0] - 0.36, k[0] + 0.36, k[1] - 0.36, k[1] + 0.36, 0.16, 0.22)
    for i in range(3):
        a, b = K[i], K[(i + 1) % 3]
        u = (b - a) / L
        n = np.array([u[1], -u[0]])
        p, q = a + u * 0.12, b - u * 0.12
        prism(o, "grey", [p + n * 0.09, q + n * 0.09, q - n * 0.09, p - n * 0.09], H - 1.72, H - 0.05, bottom=True)
        prism(o, "steel", [p + n * 0.13, q + n * 0.13, q - n * 0.13, p - n * 0.13], H - 0.07, H - 0.01, bottom=True)
        for z in (H - 1.45, H - 0.35):
            o.beam("steel", (*(a * 0.97), z), (*((a + b) / 2 * 0.55), z), 0.06)
    R = 2.02
    e = 0.16
    Q = [q for d, t in zip(D, T) for q in (d * (R - e) - t * e * 1.73, d * (R - e) + t * e * 1.73)]
    prism(o, "black", Q, z0, z1, bottom=True, top="dark")
    for i in range(3):  # the three faces, each a hand in front of the body, a pale rim along the top
        a, b = Q[2 * i + 1], Q[(2 * i + 2) % 6]
        u = (b - a) / np.linalg.norm(b - a)
        n = np.array([u[1], -u[0]])
        m_ = (0, 0, (z0 + z1) / 2)
        p, q = a + u * 0.02 + n * 0.012, b - u * 0.02 + n * 0.012
        o.face(
            "black",
            [(*p, z0 + 0.02), (*q, z0 + 0.02), (*q, z1 - 0.02), (*p, z1 - 0.02)],
            m_,
            key="bmptimes",
            uv=[(0, 1), (1, 1), (1, 0), (0, 0)],
        )
        o.beam("offwhite", (*a, z1 + 0.03), (*b, z1 + 0.03), 0.07)
    zs = [z1 - (z1 - z0) * f for f in (0.045, 0.118, 0.19, *(0.265 + 0.0765 * k for k in range(10)))]
    for d, t in zip(D, T):
        for z in zs:
            [
                o.beam("offwhite", (*(d * (R - e) + t * s_ * e * 1.6), z), (*(d * (r - 0.16) + t * s_ * 0.06), z), 0.05, 0.11)
                for s_ in (-1, 1)
            ]
        o.beam("steel", (*(d * 1.5), z1), (*(d * 1.5), H - 0.4), 0.06)
        o.beam("steel", (*(d * 1.5), H - 0.4), (*(d * (r - 0.1)), H - 0.4), 0.06)
    rod(o, "steel", -0.75, -0.35, 0.24, 0.16, z0 + 0.05)
    rod(o, "offwhite", -0.75, -0.35, 0.46, 0.16, 0.24)
    o.box("grey", 0.15, 0.95, -0.75, -0.25, 0.16, 1.10)
    o.box("dark", 0.22, 0.88, -0.765, -0.75, 0.28, 1.0)


def loophut(O, c, deg):
    """the marshals' place on the loop's island inside T6 (sprint from the air, satellite picture): a flat white roof 7.7 x 3.9 m on thin posts, under its corner a pale site cabin, the rest open with a table and a bench; x along the roof, y+ = towards T7"""
    o = O(c, deg)
    a, b, h = 3.85, 1.95, 2.62
    o.box("grey", -a + 0.15, a - 0.15, -b + 0.10, b - 0.10, -0.4, 0.10, top="offwhite")
    q = [(-a, -b), (a, -b), (a, b), (-a, b)]
    z = lambda y: h + 0.05 * (y + b)
    T_ = [(x, y, z(y) + 0.15) for x, y in q]
    U_ = [(x, y, z(y)) for x, y in q]
    o.face("white", T_, (0, 0, 0))
    o.face("offwhite", U_, (0, 0, 9))
    [o.face("white", [U_[i], U_[(i + 1) % 4], T_[(i + 1) % 4], T_[i]], (0, 0, h + 0.15)) for i in range(4)]
    for x in (-a + 0.22, 0.55, a - 0.22):
        for y in (-b + 0.18, b - 0.18) if x < 0 else (b - 0.18,):
            o.beam("dark", (x, y, 0.08), (x, y, z(y) + 0.02), 0.07)
            o.box("grey", x - 0.13, x + 0.13, y - 0.13, y + 0.13, 0.10, 0.13)
    for y in (-b + 0.18, b - 0.18):
        o.beam("dark", (-a + 0.1, y, z(y) - 0.05), (a - 0.1, y, z(y) - 0.05), 0.08)
    x0, x1, y0, y1, zt = -1.95, a - 0.25, -b + 0.22, 0.42, 2.50
    o.box("offwhite", x0, x1, y0, y1, 0.10, zt)
    for y, s in ((y0, -1), (y1, 1)):  # posts, sills and joints of the wall panels
        for x in np.linspace(x0, x1, 4):
            o.box("grey", x - 0.045, x + 0.045, *sorted((y, y + s * 0.025)), 0.10, zt)
        o.box("grey", x0, x1, *sorted((y, y + s * 0.02)), 0.10, 0.22)
        o.box("grey", x0, x1, *sorted((y, y + s * 0.02)), zt - 0.10, zt)
    for x, s in ((x0, -1), (x1, 1)):
        o.box("grey", *sorted((x, x + s * 0.02)), y0, y1, 0.10, 0.22)
        [o.box("grey", *sorted((x, x + s * 0.025)), y - 0.045, y + 0.045, 0.10, zt) for y in (y0 + 0.045, y1 - 0.045)]
    o.box("white", 2.55, 3.35, y0 - 0.36, y0 - 0.02, 1.35, 1.95, bottom=True)
    o.box("dark", 2.62, 3.05, y0 - 0.37, y0 - 0.36, 1.42, 1.88)
    o.beam("steel", (2.6, y0 - 0.2, 1.33), (3.3, y0 - 0.2, 1.33), 0.04)
    o.box("dark", 2.7, 3.2, y0 - 0.50, y0 - 0.10, 0.10, 0.62)  # the air conditioner over a dark case
    o.box("white", -0.95, -0.10, y1, y1 + 0.035, 0.14, 2.16)
    o.box("dark", -0.24, -0.18, y1 + 0.035, y1 + 0.07, 1.02, 1.16)
    o.box("glass", 0.55, 1.75, y1, y1 + 0.03, 1.05, 1.95)
    o.box("steel", 0.50, 1.80, y1, y1 + 0.05, 0.99, 1.05)
    o.box("glass", 2.15, 3.10, y1, y1 + 0.03, 1.05, 1.95)
    o.box("steel", 2.10, 3.15, y1, y1 + 0.05, 0.99, 1.05)
    o.box("offwhite", 0.7, 2.3, 0.85, 1.50, 0.82, 0.87, bottom=True)
    [o.beam("steel", (x, y, 0.10), (x, y, 0.82), 0.04) for x in (0.8, 2.2) for y in (0.92, 1.43)]
    for x in (1.0, 1.6, 2.2):
        o.box("blue", x - 0.21, x + 0.21, 0.46 + 0.10, 0.80, 0.52, 0.56, bottom=True)
        [o.beam("steel", (x + i, y, 0.10), (x + i, y, 0.52), 0.03) for i in (-0.18, 0.18) for y in (0.60, 0.77)]
    o.box("dark", -3.35, -2.35, -1.25, -0.45, 0.10, 0.95)
    o.box("grey", -3.38, -2.32, -1.28, -0.42, 0.95, 0.99)
    o.box("dark", -3.2, -2.5, 0.35, 1.05, 0.10, 0.72)
    o.box("offwhite", -3.15, -2.55, 0.40, 1.00, 0.72, 0.76)


def lightcase(O, c, deg):
    """a site lamp's dark case on a skid with its pale lid turned to the road; x along the road, y- = the road"""
    o = O(c, deg)
    o.box("grey", -0.80, 0.80, -0.45, 0.45, 0.0, 0.12, bottom=True)
    o.box("dark", -0.72, 0.72, -0.38, 0.38, 0.12, 1.02)
    o.face("offwhite", [(-0.60, -0.392, 0.26), (0.42, -0.392, 0.26), (0.42, -0.392, 0.92), (-0.60, -0.392, 0.92)], (0, 0, 0.5))
    o.box("grey", -0.76, 0.76, -0.42, 0.42, 1.02, 1.07, bottom=True)
    o.box("offwhite", -1.55, -1.15, -0.30, 0.10, 0.0, 0.10, bottom=True)


def wallboards(O, P, n, w=1.30, h=0.72, z=0.30, col="white"):
    """plain boards on the back of a rail, side by side along the line P from its start; y+ of each = the side they are seen from"""
    P = np.asarray(P, float)
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    for k in range(n):
        a, b = (np.array([np.interp(u, l, P[:, j]) for j in (0, 1)]) for u in (k * w + 0.03, (k + 1) * w - 0.03))
        t = b - a
        o = O(tuple((a + b) / 2), np.degrees(np.arctan2(t[1], t[0])))
        x = np.linalg.norm(t) / 2
        o.box(col, -x, x, -0.02, 0.02, z, z + h, bottom=True)
        [o.beam("steel", (s * x * 0.8, -0.03, z - 0.28), (s * x * 0.8, -0.03, z + h), 0.04) for s in (-1, 1)]


def tent(O, c, deg, z):
    """the dark blue-black gabled tent on the crest (walk 907-910 s): 8.6 x 4.2 m on a low deck, walls with clear window panels, an open white-framed porch with a blue awning at one end, a small one at the other"""
    o = O(c, deg, z)
    L, W, e, r = 4.3, 2.1, 1.98, 3.0
    o.box("wood", -L - 2.3, L + 1.6, -W - 0.25, W + 0.25, -1.9, 0.10)
    o.box("navy", -L, L, -W, W, 0.10, e, top="dark")
    for s in (-1, 1):
        o.face(
            "navy",
            [(-L - 0.15, s * (W + 0.18), e - 0.09), (L + 0.15, s * (W + 0.18), e - 0.09), (L + 0.15, 0, r), (-L - 0.15, 0, r)],
            (0, 0, 1),
        )
        o.face(
            "dark",
            [
                (-L - 0.15, s * (W + 0.18), e - 0.12),
                (L + 0.15, s * (W + 0.18), e - 0.12),
                (L + 0.15, 0, r - 0.03),
                (-L - 0.15, 0, r - 0.03),
            ],
            (0, 0, 9),
        )
        o.face("navy", [(s * L, -W, e), (s * L, W, e), (s * L, 0, r - 0.04)], (0, 0, 2))
        o.beam("steel", (s * (L + 0.16), -W - 0.18, e - 0.09), (s * (L + 0.16), 0, r + 0.01), 0.06)
        o.beam("steel", (s * (L + 0.16), W + 0.18, e - 0.09), (s * (L + 0.16), 0, r + 0.01), 0.06)
        o.beam("grey", (-L - 0.15, s * (W + 0.18), e - 0.10), (L + 0.15, s * (W + 0.18), e - 0.10), 0.07)
        for x in np.arange(-L + 1.08, L, 2.15):
            o.face(
                "glass",
                [
                    (x - 0.72, s * (W + 0.012), 0.95),
                    (x + 0.72, s * (W + 0.012), 0.95),
                    (x + 0.72, s * (W + 0.012), 1.85),
                    (x - 0.72, s * (W + 0.012), 1.85),
                ],
                (0, 0, 1),
            )
            o.beam("steel", (x + 1.075, s * (W + 0.02), 0.10), (x + 1.075, s * (W + 0.02), e), 0.05) if x + 1.2 < L else None
    o.beam("steel", (-L - 0.16, 0, r + 0.02), (L + 0.16, 0, r + 0.02), 0.07)
    for x0, x1, h in ((L, L + 1.6, 2.1), (-L - 2.3, -L, 1.75)):
        q = x1 if x1 > 0 else x0
        [o.beam("white", (q, y, 0.10), (q, y, h), 0.06) for y in (-W + 0.1, W - 0.1)]
        i_ = L if q > 0 else -L
        o.face("blue", [(i_, -W, h + 0.22), (i_, W, h + 0.22), (q, W, h), (q, -W, h)], (0, 0, 0))
        o.face("offwhite", [(i_, -W, h + 0.19), (i_, W, h + 0.19), (q, W, h - 0.03), (q, -W, h - 0.03)], (0, 0, 9))
        o.face("white", [(q, -W, h - 0.22), (q, W, h - 0.22), (q, W, h), (q, -W, h)], (0, 0, h))
        for z in (0.55, 1.05):
            o.beam("white", (q, -W + 0.1, z), (q, W - 0.1, z), 0.04)
    o.box("white", L + 0.35, L + 1.35, -1.2, 0.4, 0.10, 0.95)


def screen(O, c, deg):
    """the mesh screen beside it: eight thin posts under an arched top, 9 m wide, two rails, fine white netting, feet behind"""
    o = O(c, deg)
    X = np.linspace(-4.5, 4.5, 9)
    Z = 0.55 + 1.95 * np.sqrt(np.clip(1 - (X / 4.9) ** 2, 0, 1))
    F = 14
    xs = np.linspace(-4.5, 4.5, 2 * F + 1)
    zs = 0.55 + 1.95 * np.sqrt(np.clip(1 - (xs / 4.9) ** 2, 0, 1))
    for x, z in zip(X, Z):
        o.beam("steel", (x, 0, -0.4), (x, 0, z), 0.06)
        o.beam("steel", (x, 0, z * 0.7), (x, 0.9, -0.3), 0.04)
    for a, b, za, zb in zip(xs, xs[1:], zs, zs[1:]):
        o.beam("white", (a, 0, za), (b, 0, zb), 0.05)
    for h in (0.35, 1.2):
        k = np.abs(xs) <= 4.5 if h < 1 else zs > h + 0.1
        q = xs[k]
        o.beam("steel", (q[0], -0.01, h), (q[-1], -0.01, h), 0.035)
    for x in np.arange(-4.4, 4.41, 0.20):
        z = float(np.interp(x, xs, zs))
        o.beam("offwhite", (x, 0.01, 0.05), (x, 0.01, z), 0.012)


def quad(o, col="navy"):
    """a marshals' quad bike"""
    o.side(col, [(-0.86, 0.50), (0.80, 0.50), (0.98, 0.66), (0.72, 0.92), (-0.84, 0.84), (-0.98, 0.70)], -0.24, 0.24)
    o.box("dark", -0.62, 0.62, -0.20, 0.20, 0.26, 0.52)
    o.box("black", -0.52, 0.16, -0.18, 0.18, 0.84, 0.98)
    for x in (0.62, -0.62):
        [o.wheel(x, y, 0.29, 0.22, 14) for y in (-0.45, 0.45)]
        [o.box(col, x - 0.30, x + 0.30, *sorted((y * 0.56, y * 1.36)), 0.62, 0.66, bottom=True) for y in (-0.45, 0.45)]
        o.beam("dark", (x, -0.40, 0.29), (x, 0.40, 0.29), 0.06)
    o.beam("dark", (0.46, 0, 0.86), (0.30, 0, 1.12), 0.06)
    o.beam("dark", (0.30, -0.38, 1.12), (0.30, 0.38, 1.12), 0.045)
    [o.box("black", 0.24, 0.34, *sorted((y, y * 1.34)), 1.095, 1.145) for y in (-0.30, 0.30)]
    for x0, x1 in ((0.50, 0.98), (-1.02, -0.54)):
        [o.beam("steel", (x0, y, 0.96), (x1, y, 0.96), 0.03) for y in (-0.30, -0.10, 0.10, 0.30)]
        [o.beam("steel", (x, -0.32, 0.96), (x, 0.32, 0.96), 0.03) for x in (x0, x1)]
        [o.beam("steel", (x, y, 0.64), (x, y, 0.96), 0.025) for x in (x0 + 0.06, x1 - 0.06) for y in (-0.20, 0.20)]
    o.box("lamp", 0.965, 0.995, -0.16, 0.16, 0.70, 0.78)
    o.box("red", -1.0, -0.975, -0.12, 0.12, 0.72, 0.78)


def netframe(O, c, deg, w=3.4, h=2.5):
    """a light frame with fine netting on two feet; x along it"""
    o = O(c, deg)
    X = w / 2
    for x in (-X, 0, X):
        o.beam("steel", (x, 0, 0), (x, 0, h), 0.05)
        o.beam("steel", (x, -0.55, 0.04), (x, 0.55, 0.04), 0.05)
        o.beam("steel", (x, 0.5, 0.06), (x, 0, 1.0), 0.035)
    for z in (0.12, h / 2, h):
        o.beam("steel", (-X, 0, z), (X, 0, z), 0.045)
    [o.beam("offwhite", (x, 0, 0.12), (x, 0, h), 0.012) for x in np.arange(-X + 0.17, X, 0.17)]
    [o.beam("offwhite", (-X, 0, z), (X, 0, z), 0.012) for z in np.arange(0.29, h, 0.17)]


def bin_(o, col="yellow"):
    """an extinguisher's barrel by the wall"""
    rod(o, col, 0, 0, 0.27, 0, 0.95)
    rod(o, "orange", 0, 0, 0.285, 0.95, 1.03)
    rod(o, "dark", 0, 0, 0.275, 0.40, 0.46)


def mpsign(O, c, deg, k, f=1):
    """a flag post between two sectors: the white oval with its number and two white plates hung on the fence; x along the wall, y+ = away from the track, f = which end the oval is at"""
    o = O(c, deg)
    a = np.linspace(0, 2 * np.pi, 29)[:-1]
    R = [(-0.55 * f + 0.56 * np.cos(t), 0.0, 2.34 + 0.335 * np.sin(t)) for t in a]
    uv = [((k + 0.5 + 0.5 * np.cos(t)) / NS, 0.5 - 0.5 * np.sin(t)) for t in a]
    o.face("white", R, (-0.55 * f, 1, 2.34), key="bmpsign", uv=uv)
    o.face("grey", [(x, 0.03, z) for x, _, z in R], (-0.55 * f, -1, 2.34))
    for x in (0.33 * f, 0.90 * f):
        o.box("white", x - 0.24, x + 0.24, 0.0, 0.03, 2.06, 2.60, bottom=True)
        o.face(
            "grey", [(x - 0.10, -0.004, 2.16), (x + 0.10, -0.004, 2.16), (x + 0.10, -0.004, 2.50), (x - 0.10, -0.004, 2.50)], (x, 1, 2.3)
        )


def xfence(o, l, h=1.05):
    """a folding lattice barrier in orange and white, open to the length l"""
    n = max(2, int(round(l / 0.30)))
    for i in range(n):
        a, b = i * l / n, (i + 1) * l / n
        o.beam("orange" if i % 2 else "offwhite", (a, -0.012, 0.16), (b, -0.012, h), 0.045, 0.02)
        o.beam("offwhite" if i % 2 else "orange", (a, 0.012, h), (b, 0.012, 0.16), 0.045, 0.02)
    for x in (0, l):
        o.beam("orange", (x, 0, 0), (x, 0, h + 0.06), 0.05)
        o.box("dark", x - 0.06, x + 0.06, -0.24, 0.24, 0.0, 0.05, bottom=True)


def cage(o, l, w, h, fill="canvas"):
    """a wire-mesh stillage on a wooden pallet, two thirds full"""
    X, Y = l / 2, w / 2
    o.box("wood", -X, X, -Y, Y, 0.0, 0.14)
    o.box(fill, -X + 0.06, X - 0.06, -Y + 0.06, Y - 0.06, 0.14, h * 0.66)
    for y in (-Y, Y):
        [o.beam("steel", (x, y, 0.14), (x, y, h), 0.018) for x in np.linspace(-X, X, int(l / 0.17) + 1)]
        [o.beam("steel", (-X, y, z), (X, y, z), 0.018) for z in np.linspace(0.30, h, 5)]
    for x in (-X, X):
        [o.beam("steel", (x, y, 0.14), (x, y, h), 0.018) for y in np.linspace(-Y, Y, int(w / 0.17) + 1)[1:-1]]
        [o.beam("steel", (x, -Y, z), (x, Y, z), 0.018) for z in np.linspace(0.30, h, 5)]


def furled(o, col="red"):
    """a closed parasol in its foot"""
    o.box(col, -0.22, 0.22, -0.22, 0.22, 0.0, 0.16)
    o.box("white", -0.17, 0.17, -0.17, 0.17, 0.16, 0.34)
    o.beam("steel", (0, 0, 0.3), (0, 0, 2.05), 0.04)
    for z0, z1, r0, r1 in ((0.72, 1.15, 0.13, 0.11), (1.15, 1.98, 0.11, 0.025)):
        a = np.linspace(0, 2 * np.pi, 9)
        for k, (p, q) in enumerate(zip(a, a[1:])):
            o.face(
                col if k % 4 == 0 else "white",
                [
                    (r0 * np.cos(p), r0 * np.sin(p), z0),
                    (r0 * np.cos(q), r0 * np.sin(q), z0),
                    (r1 * np.cos(q), r1 * np.sin(q), z1),
                    (r1 * np.cos(p), r1 * np.sin(p), z1),
                ],
                (0, 0, (z0 + z1) / 2),
            )


def hut12(o):
    """the marshals' cabin inside T12 (race 2024 from the air, satellite picture): boarded in pale blue grey under a white hipped roof on thin posts, the roof far wider than the cabin at the back, an open niche at one end; x along it, y- = the lane"""
    o.box("grey", -4.0, 4.0, -1.80, 1.80, -0.45, 0.14)
    x0, x1, xn, y0, y1, h = -3.72, 1.90, 2.80, -1.45, 0.75, 2.52
    o.box("siding", x0, x1, y0, y1, 0.14, h)
    o.box("siding", x1, xn, 0.30, y1, 0.14, h)
    o.box("siding", xn - 0.07, xn, y0, 0.30, 0.14, h)
    for z in np.arange(0.36, h - 0.1, 0.215):
        o.box("grey", x0 - 0.007, x1 + 0.001, y0 - 0.007, y1 + 0.007, z, z + 0.016, bottom=True)  # the joints of the boards
    o.box("maroon", x1 + 0.04, xn - 0.11, 0.24, 0.30, 0.95, 2.30, bottom=True)
    [o.box("wood", x1 + 0.02, xn - 0.09, -0.30, 0.28, z, z + 0.035, bottom=True) for z in (0.95, 1.40, 1.85)]
    o.box("offwhite", x1 + 0.10, xn - 0.16, -1.10, -0.35, 0.14, 0.80)
    o.box("dark", x1 + 0.20, xn - 0.26, -1.11, -1.10, 0.24, 0.68)  # shelves and a cool box in the niche
    for x, z, w in ((-1.0, 1.62, 0.13), (0.62, 1.72, 0.16)):
        o.box("dark", x - w, x + w, y0 - 0.13, y0, z, z + 0.42, bottom=True)
    o.box("grey", -2.9, -2.0, y1, y1 + 0.03, 0.14, 2.16)
    o.box("dark", -2.12, -2.05, y1 + 0.03, y1 + 0.06, 1.05, 1.18)
    [o.box("glass", a, a + 1.0, y1, y1 + 0.025, 1.15, 1.95, bottom=True) for a in (-1.3, 0.3)]
    o.box("offwhite", x0 - 0.30, x0, -0.75, 0.0, 1.45, 2.05, bottom=True)
    o.box("dark", x0 - 0.315, x0 - 0.30, -0.66, -0.09, 1.52, 1.98, bottom=True)  # door, windows and the air conditioner on the far sides
    for x in (-3.80, -0.80, 2.92, 3.80):
        [o.box("steel", x - 0.035, x + 0.035, y - 0.035, y + 0.035, 0.0, h + 0.02) for y in ((-1.66, 1.66) if abs(x) > 1 else (-1.66,))]
    X, Y, z = 3.98, 1.80, h + 0.02
    o.box("offwhite", -X, X, -Y, Y, z, z + 0.10, bottom=True)
    E_ = [
        (-X - 0.02, -Y - 0.02, z + 0.10),
        (X + 0.02, -Y - 0.02, z + 0.10),
        (X + 0.02, Y + 0.02, z + 0.10),
        (-X - 0.02, Y + 0.02, z + 0.10),
    ]
    A, B_ = (-2.18, 0, z + 1.02), (2.18, 0, z + 1.02)
    for f in ([E_[0], E_[1], B_, A], [E_[2], E_[3], A, B_], [E_[1], E_[2], B_], [E_[3], E_[0], A]):
        o.face("white", f, (0, 0, 0))


def t12in(O):
    """the marshals' yard inside T12 (sprint and race 2024 from the air, satellite picture): the cabin beside the lane; on the grass in its loop the generator behind two wire stillages, a cabinet and lattice barriers; by the wall their table, a stillage and closed parasols, the post's number on the fence; the recovery tractor in the loop's bend; behind the wall outside T12 the crane lorry, a second tractor, their table and that post's number"""
    from raceweek import cabinet, tractor, crane_truck, pickup

    hut12(O((-40.15, 625.2), 99.1))
    o = O((-45.3, 616.8), 97.0)
    o.box("wood", -1.45, 1.35, -0.85, 0.85, 0.0, 0.12)
    o.box("dark", -1.15, 1.15, -0.72, 0.72, 0.12, 1.82)
    o.box("white", -1.02, 1.12, -0.735, -0.72, 0.30, 1.74, bottom=True)
    o.box("white", -1.02, 1.12, 0.72, 0.735, 0.30, 1.74, bottom=True)
    [o.box("dark", x, x + 0.42, -0.742, -0.735, z, z + 0.10, bottom=True) for x, z in ((-0.62, 1.36), (0.18, 1.22))]
    [o.box("offwhite", a, a + 1.10, -0.70, 0.70, 1.82, 1.88) for a in (-1.12, 0.02)]
    o.box("grey", 1.15, 1.17, -0.55, 0.55, 0.45, 1.55, bottom=True)  # the generator
    for x in (-0.9, 0.9):
        o.beam("dark", (x, -0.5, 1.88), (x, 0.5, 1.88), 0.04)
    cage(O((-43.35, 616.6), 97.0), 1.75, 0.95, 1.12)
    cage(O((-43.55, 618.25), 95.0), 1.25, 0.95, 0.98, "offwhite")
    o = O((-48.0, 619.2), 97.0)
    o.box("grey", -0.32, 0.32, -0.28, 0.28, 0.0, 1.30)
    o.box("offwhite", -0.36, 0.36, -0.32, 0.32, 1.30, 1.36, bottom=True)
    xfence(O((-45.5, 613.6), 88.0), 1.5)
    xfence(O((-46.9, 614.3), 28.0), 1.4)
    xfence(O((-45.0, 619.3), 118.0), 3.6)
    xfence(O((-46.8, 622.6), 200.0), 1.9)
    o = O((-44.4, 622.3), 96.0)
    [o.box("steel", -0.72, 0.72, -0.34 + i * 0.02, 0.34 - i * 0.02, 0.04 + i * 0.27, 0.24 + i * 0.27, bottom=True) for i in range(4)]
    [o.box("dark", x - 0.05, x + 0.05, -0.40, 0.40, 0.0, 1.10) for x in (-0.60, 0.60)]  # spare rail beams on a rack
    o = O((-29.6, 612.2), 78.0)
    o.box("dark", -0.52, 0.52, -0.34, 0.34, 0.0, 0.80)
    o.box("offwhite", -0.56, 0.56, -0.38, 0.38, 0.80, 0.84, bottom=True)
    [
        rod(o, c, x, y, 0.045, 0.84, 1.12, 8)
        for x, y, c in ((-0.35, 0.1, "white"), (-0.2, -0.12, "red"), (0.05, 0.15, "white"), (0.18, -0.05, "offwhite"))
    ]
    o.box("canvas", 0.26, 0.48, -0.2, 0.16, 0.84, 1.02)
    furled(O((-32.3, 613.4), 20.0))
    cage(O((-29.9, 614.9), 84.0), 1.05, 0.75, 0.86, "dark")
    furled(O((-30.7, 615.5), 50.0))
    mpsign(O, (-23.19, 609.50), 76.0, 10, -1)
    o = O((-24.02, 607.38), 60.8)
    o.beam("dark", (0.02, 0.14, 2.45), (1.95, 0.14, 0.04), 0.07)
    cabinet(O((-45.8, 642.9), 96.0), "white", 1.7, 1.3, 1.95)
    tractor(O((-40.6, 602.9), 20.0))
    pickup(O((-31.5, 619.2), -76.0))
    t11tip(O)
    t8out(O)
    for a, b in (((-37.5, 599.6), (-36.1, 600.2)), ((-30.1, 605.8), (-31.2, 604.2))):
        o = O(a, float(np.degrees(np.arctan2(b[1] - a[1], b[0] - a[0]))))
        o.beam(
            "dark", (0.0, 0.05, 2.6), (float(np.hypot(b[0] - a[0], b[1] - a[1])) + 0.5, 0.05, 0.05), 0.07
        )  # the braces of the gate's fence
    # outside T12, behind the wall with the boards
    crane_truck(O((-127.95, 609.6), 107.0))
    tractor(O((-130.15, 617.7), 104.0))
    mpsign(O, (-130.47, 632.6), 97.6, 11, 1)
    o = O((-130.9, 624.6), 101.0)
    o.box("white", -0.95, 0.95, -0.38, 0.38, 0.70, 0.745, bottom=True)
    [o.beam("steel", (i, j, 0), (i, j, 0.70), 0.035) for i in (-0.85, 0.85) for j in (-0.3, 0.3)]
    o.box("dark", -0.75, -0.20, -0.26, 0.2, 0.745, 1.0)
    o.box("canvas", 0.15, 0.55, -0.2, 0.2, 0.745, 0.95)
    o.box("offwhite", 1.35, 1.95, -0.32, 0.32, 0.0, 0.92)
    o.box("dark", 1.33, 1.97, -0.34, 0.34, 0.92, 0.97, bottom=True)


def t8out(O):
    """behind the wall out of T8 where the link road comes in (race 2024 from the air, lap 1): the marshals' folding tables and cases, two grey cabinets; across the road a sunshade by the wall with their gear"""
    from raceweek import cabinet

    sunshade(O, (186.7, 332.9), 60.0)
    cabinet(O((184.6, 335.2), 60.0), "red", 0.9, 0.7, 0.9)
    cabinet(O((188.3, 328.5), 58.0), "dark", 1.4, 0.8, 1.0)
    for (x, y), a in (((174.6, 297.2), 118.0), ((172.4, 299.6), 122.0), ((176.8, 294.4), 112.0)):
        o = O((x, y), a)
        o.box("white", -0.9, 0.9, -0.38, 0.38, 0.70, 0.745, bottom=True)
        [o.beam("steel", (i, j, 0), (i, j, 0.70), 0.035) for i in (-0.8, 0.8) for j in (-0.3, 0.3)]
        o.box("dark", -0.55, 0.05, -0.26, 0.2, 0.745, 1.02)
        o.box("offwhite", 0.25, 0.65, -0.2, 0.22, 0.745, 0.93)
    cabinet(O((168.0, 303.4), 118.0), "grey", 1.2, 0.8, 1.5)


class Big:
    """the same object, k times as large"""

    def __init__(s, o, k):
        s.o, s.k = o, k

    def _q(s, v):
        return tuple(s._q(x) for x in v) if isinstance(v, (tuple, list)) else v * s.k

    def box(s, col, *q, **k):
        s.o.box(col, *(v * s.k for v in q), **k)

    def side(s, col, pts, a, b):
        s.o.side(col, [s._q(p) for p in pts], a * s.k, b * s.k)

    def beam(s, col, a, b, w, h=None):
        s.o.beam(col, s._q(a), s._q(b), w * s.k, *(() if h is None else (h * s.k,)))

    def wheel(s, x, y, r, w, *n):
        s.o.wheel(x * s.k, y * s.k, r * s.k, w * s.k, *n)


def tyres(o, x, y, n, r=0.33, h=0.24, white=True):
    """loose tyres laid one on the other, every second one with a white wall"""
    for i in range(n):
        d = 0.03 * np.sin(i * 2.4 + x * 5)
        rod(o, "tyre", x + d, y - d, r, i * h + 0.015, (i + 1) * h - 0.012, 16)
        if white and (i + int(x * 3)) % 2 == 0:
            rod(o, "offwhite", x + d, y - d, r + 0.004, i * h + 0.06, (i + 1) * h - 0.06, 16)
    rod(o, "black", x, y, r * 0.56, n * h - 0.010, n * h + 0.002, 14)


def t11tip(O):
    """the marshals' corner in the tip of the yellow wall inside T11 (sprint 2024 from the air, lap 1, three close frames): a large orange forklift, stacks of loose tyres by the fence, a black case, two small red and white trolleys along the rails, a folded
    white sunshade, a signal mast, a green plate over the end of the tyre row across the opening, a cabinet at the foot of the floodlight and a camera pole by the wall"""
    from raceweek import forklift, cabinet

    f = Big(O((47.2, 581.2), 124.0), 1.24)
    forklift(f)
    f.box("red", -0.80, 0.52, -0.58, 0.58, 2.155, 2.19)
    o = O((49.6, 577.6), 121.0)
    for x, y, n in ((-1.15, 0.10, 4), (-0.42, -0.18, 4), (0.28, 0.12, 5), (0.98, -0.10, 4), (-0.75, 0.62, 3)):
        tyres(o, x, y, n)
    o = O((44.5, 584.7), 136.0)
    o.box("black", -1.05, 1.05, -0.45, 0.45, 0.10, 0.98, bottom=True)
    o.box("dark", -1.08, 1.08, -0.48, 0.48, 0.98, 1.03, bottom=True)
    [o.box("dark", x - 0.10, x + 0.10, y - 0.08, y + 0.08, 0, 0.10) for x in (-0.85, 0.85) for y in (-0.32, 0.32)]
    for c, t in (((36.9, 583.9), 190.0), ((37.0, 582.6), 200.0)):
        o = O(c, t)
        o.box("offwhite", -0.75, 0.60, -0.42, 0.42, 0.34, 0.74, bottom=True)
        o.box("red", -0.55, 0.35, -0.40, 0.40, 0.74, 0.90)
        o.box("dark", -0.80, 0.65, -0.36, 0.36, 0.26, 0.34, bottom=True)
        o.beam("steel", (0.60, 0, 0.60), (1.15, 0, 0.95), 0.05)
        [o.wheel(x, y, 0.20, 0.12, 14) for x in (-0.45, 0.35) for y in (-0.40, 0.40)]
    o = O((38.4, 581.2), 0.0)
    rod(o, "dark", 0, 0, 0.22, 0, 0.08)
    o.beam("steel", (0, 0, 0), (0, 0, 2.5), 0.05)
    a = np.linspace(0, 2 * np.pi, 9)[:-1]
    C = [(0.21 * np.cos(t), 0.21 * np.sin(t), 1.35) for t in a]
    for p, q in zip(C, C[1:] + C[:1]):
        o.face("white", [p, q, (0, 0, 2.48)], (0, 0, 1.5))
        o.face("offwhite", [p, q, (0, 0, 1.18)], (0, 0, 1.5))
    o = O((36.4, 580.9), 100.0)
    o.box("grey", -0.18, 0.18, -0.18, 0.18, -0.1, 0.12)
    o.beam("steel", (0, 0, 0), (0, 0, 5.6), 0.09)
    o.box("white", -0.05, 0.05, -0.26, 0.26, 2.55, 3.10, bottom=True)
    o.box("white", -0.05, 0.05, -0.24, 0.24, 4.15, 4.55, bottom=True)
    o.beam("steel", (0, 0, 5.5), (0, 0.5, 5.75), 0.05)
    o = O((34.17, 584.72), 16.3)
    o.box("green", -0.02, 0.16, -2.02, 0.06, 0.02, 1.26, bottom=True)
    o.box("dark", -0.03, 0.17, -2.03, 0.07, 1.26, 1.29)  # x along the row, away from the opening; across the ends of its tyres
    cabinet(O((35.7, 573.3), 120.0), "offwhite", 0.75, 0.45, 1.15)
    campole(O, (55.6, 568.6), -58.0, 1, 5.6)


def booth(O, c, deg):
    """a small scaffold platform wrapped in black netting on three sides, open to the service road, a grey sheet for a roof, two folding chairs in it (behind T14's outside wall, race lap 1 of 2024 from the air)"""
    o = O(c, deg)
    X, Y, H = 1.05, 0.85, 2.9
    for x in (-X, X):
        for y in (-Y, Y):
            o.beam("steel", (x, y, -0.1), (x, y, H), 0.055)
    for z in (0.45, 1.45, H):
        [o.beam("steel", (-X, y, z), (X, y, z), 0.045) for y in (-Y, Y)]
        [o.beam("steel", (x, -Y, z), (x, Y, z), 0.045) for x in (-X, X)]
    o.box("grey", -X + 0.03, X - 0.03, -Y + 0.03, Y - 0.03, 0.47, 0.53, bottom=True)
    o.box("grey", -X - 0.12, X + 0.12, -Y - 0.12, Y + 0.12, H + 0.03, H + 0.08, bottom=True)
    o.box("black", -X, X, Y + 0.03, Y + 0.05, 1.15, H - 0.05, bottom=True)
    [o.box("black", *sorted((s_ * (X + 0.03), s_ * (X + 0.05))), -Y, Y, 1.15, H - 0.05, bottom=True) for s_ in (-1, 1)]
    for x in (-0.45, 0.45):
        o.box("dark", x - 0.21, x + 0.21, -0.12, 0.30, 0.93, 0.97, bottom=True)
        o.box("dark", x - 0.21, x + 0.21, -0.16, -0.12, 0.97, 1.38, bottom=True)
        [o.beam("steel", (x + i, y, 0.53), (x + i, y, 0.93), 0.03) for i in (-0.18, 0.18) for y in (-0.09, 0.27)]


def bikes(O, c, deg, n=3):
    """bicycles leaning on the wall: two thin wheels, a frame, saddle and handlebar each"""
    for i in range(n):
        o = O((c[0] + 1.9 * i * np.cos(np.radians(deg)), c[1] + 1.9 * i * np.sin(np.radians(deg))), deg + (2.0, -3.0, 1.0)[i % 3])
        col = ("dark", "navy", "red")[i % 3]
        for x in (-0.52, 0.52):
            a = np.linspace(0, 2 * np.pi, 15)
            [
                o.beam(
                    "tyre", (x + 0.33 * np.cos(p), 0, 0.34 + 0.33 * np.sin(p)), (x + 0.33 * np.cos(q), 0, 0.34 + 0.33 * np.sin(q)), 0.035
                )
                for p, q in zip(a, a[1:])
            ]
        for p, q in (
            ((-0.52, 0, 0.34), (-0.16, 0, 0.86)),
            ((-0.16, 0, 0.86), (0.40, 0, 0.88)),
            ((-0.05, 0, 0.32), (0.40, 0, 0.88)),
            ((-0.52, 0, 0.34), (-0.05, 0, 0.32)),
            ((-0.20, 0, 0.95), (-0.05, 0, 0.32)),
            ((0.40, 0, 0.98), (0.52, 0, 0.34)),
        ):
            o.beam(col, p, q, 0.035)
        o.box("black", -0.34, -0.10, -0.06, 0.06, 0.94, 0.99, bottom=True)
        o.beam("dark", (0.38, -0.26, 1.0), (0.38, 0.26, 1.0), 0.035)


def t10(O):
    """T10 (race lap 1 and a replay of 2024 from the air): behind the tyre wall's end at the link road two white sunshades and a white quad; along the fence of the ring inside the corner two white bags of dust, a trolley, a red quad, and by its
    end a black quad and a small light mast"""
    for c, t in (((309.9, 169.6), 60.0), ((307.6, 165.2), 60.0)):
        sunshade(O, c, t)
    quad(O((305.3, 160.6), 150.0), "white")
    quad(O((259.8, 203.9), 72.0), "red")
    quad(O((243.9, 179.6), 8.0), "black")
    for c in ((258.75, 201.6), (258.4, 197.9)):
        o = O(c, 66.0)
        rod(o, "offwhite", 0, 0, 0.47, 0.06, 1.02)
        rod(o, "white", 0, 0, 0.50, 0.90, 1.00)
        rod(o, "grey", 0, 0, 0.40, 1.02, 1.05)
        o.box("grey", -0.5, 0.5, -0.5, 0.5, 0, 0.10)
    o = O((260.35, 206.0), 70.0)
    o.box("grey", -0.45, 0.45, -0.28, 0.28, 0.16, 0.20, bottom=True)
    o.box("offwhite", -0.36, 0.30, -0.24, 0.24, 0.20, 0.72)
    [o.wheel(x, y, 0.08, 0.05, 10) for x in (-0.34, 0.34) for y in (-0.24, 0.24)]
    [o.beam("dark", (-0.45, y, 0.2), (-0.52, y, 1.05), 0.035) for y in (-0.24, 0.24)]
    o.beam("dark", (-0.52, -0.24, 1.05), (-0.52, 0.24, 1.05), 0.035)
    o = O((240.4, 180.0), 95.0)
    o.box("grey", -0.35, 0.35, -0.35, 0.35, -0.1, 0.14)
    o.beam("steel", (0, 0, 0), (0, 0, 4.6), 0.10)
    o.beam("steel", (-0.55, 0, 4.55), (0.55, 0, 4.55), 0.06)
    [o.box("white", x - 0.17, x + 0.17, -0.10, 0.10, 4.58, 4.84, bottom=True) for x in (-0.42, 0.0, 0.42)]


def build(B, m):
    from raceweek import loader

    O = lambda c, deg, z=0.0: Obj(B, m, c, deg, z)
    petrol(O)
    t12in(O)
    t10(O)
    # T1's outside (walk 54-60 s; race week 2024 from the air): the marshals' shelter behind the fence before the opening, the arrow for the cars that come, a loader and a sunshade on the service road
    shelter(O, (-233.26, -269.88), -166.8)
    arrow(O, (-241.61, -269.74), -166.8)
    loader(O((-342.43, -294.88), -164.0), "red")
    sunshade(O, (-349.53, -297.47), 14.0)
    # the black cloth over the straight's wall where the marshals stand, its last 21 m before the rail (race laps 1 and 12 of 2024 from above)
    q = np.array([(731.76, -275.62), (737.86, -284.16), (744.21, -293.02)])
    for a_, b_ in zip(q, q[1:]):
        c = (a_ + b_) / 2
        o = O(tuple(c), float(np.degrees(np.arctan2(*(b_ - a_)[::-1]))))
        l_ = float(np.linalg.norm(b_ - a_)) / 2 + 0.02
        o.box("dark", -l_, l_, -0.22, 0.22, 1.255, 1.28, bottom=True)
        [o.box("dark", -l_, l_, y - 0.012, y + 0.012, 0.98, 1.27, bottom=True) for y in (-0.215, 0.215)]
    o = O((283.0, -118.56), 199.3)
    [
        (
            o.box("dark", x, x + 0.84, 0.0, 0.20, 0.0, 1.12),
            o.box("grey", x - 0.02, x + 0.86, -0.01, 0.21, 1.12, 1.14, bottom=True),
            o.box("grey", x + 0.30, x + 0.54, 0.20, 0.62, 0.0, 0.05),
            o.beam("grey", (x + 0.42, 0.58, 0.04), (x + 0.42, 0.20, 0.80), 0.04),
        )
        for x in (-0.95, 0.11)
    ]  # two slim dark boards close the end of the pit entry's left rail, in line with it (race 2024 from above the entry)
    # T15's corner where the wall opens (s 4914): sign, plates, screen; the shelter and the toilet farther back along the same wall
    corner(O, (681.72, -301.02), 120.1, 1, 0, (681.54, -302.54))
    shelter(O, (682.45, -308.25), 120.1)
    toilet(O, (686.85, -315.3), 120.1)
    corner(O, (746.27, -396.34), 126.7, 1, 1)  # and T14's, behind the start of the next wall (s 4824)
    # the opening by the T14 stand's end (s 4791, race lap 1 from the air): the arrow on the fence before it, the marshals' shelter, a netted booth and a site toilet close behind the fence, bicycles on the stand's wall, a lamp pole with a cabinet, a tall thin mast
    arrow(O, (791.35, -314.10), -56.0)
    shelter(O, (789.05, -306.70), -55.0)
    booth(O, (784.95, -300.95), 124.5)
    toilet(O, (781.20, -295.45), 34.0)
    bikes(O, (795.6, -311.9), -55.0)
    o = O((793.0, -307.6), -55.0)
    o.box("grey", -0.42, 0.42, -0.30, 0.30, 0.0, 1.55)
    o.box("offwhite", -0.46, 0.46, -0.34, 0.34, 1.55, 1.60, bottom=True)
    o.beam("grey", (0.0, 0.32, -0.2), (0.0, 0.32, 7.2), 0.16)
    o.beam("grey", (0.0, 0.32, 7.1), (0.0, -1.0, 7.35), 0.07)
    o.box("offwhite", -0.16, 0.16, -1.35, -0.90, 7.30, 7.40, bottom=True)  # the lamp pole with its cabinet by the stand's wall
    o = O((807.4, -332.5), -57.0)
    o.beam("grey", (0, 0, -0.3), (0, 0, 9.4), 0.09)
    o.box("grey", -0.22, 0.22, -0.22, 0.22, 0.0, 0.12)
    # camera poles behind the wall past that opening, one before the T14 stand (walk 896-908 s)
    for c, d in (
        ((813.37, -343.29), 118.5),
        ((827.94, -367.09), 121.7),
        ((842.93, -390.67), 123.4),
        ((858.69, -413.76), 124.9),
        ((786.45, -304.45), 123.5),
    ):
        campole(O, c, d, 1, 6.0)
    # T16's outside: poles, the light panel behind the piece closed by beams, the round sign at the end of the fence, the arrow, the lookout (walk 964-982 s)
    for c in ((551.49, -71.75), (525.48, -38.17), (511.58, -19.08)):
        campole(O, c, 127.5, 1, 6.4)
    screenpost(O, (550.74, -70.87), 127.5)
    post16(O, (540.29, -58.48), 127.5)
    arrow(O, (543.55, -62.53), 127.4, -1)
    lookout(O, (544.69, -59.76), 127.5)
    o = O((539.29, -55.71), 127.5)
    o.box("grey", -0.20, 0.20, -0.20, 0.20, -0.1, 0.08)
    o.beam("steel", (0, 0, 0), (0, 0, 6.9), 0.06)
    o.beam("steel", (-0.62, 0, 6.35), (0.62, 0, 6.35), 0.045)
    [o.beam("white", (x, 0, 5.75), (x, 0, 6.95), 0.05) for x in (-0.62, 0.62)]  # the radio aerial like an H
    corner(O, (296.78, -143.05), -166.8, 1, 3)
    screenpost(O, (294.37, -143.72), -166.8)
    arrow(O, (299.49, -142.31), -166.8, -1)  # behind the main straight's left wall where its two pieces meet (walk 1033 s)
    # T3's outside where the wall opens (walk 130 and 146 s): the round sign behind the start of the black wall, the light panel beside it, a site toilet behind the end of the green one
    corner(O, (-258.4, -210.75), 151.4, 1, 4)
    screenpost(O, (-255.6, -212.9), 259.0)
    toilet(O, (-258.3, -200.9), 120.5)
    # T5's opening (walk 202-218 s, satellite picture): the sign where the next wall starts, loudspeakers, the toilet and the marshals' shelter behind the first wall, clear of the way out; farther on a camera pole
    corner(O, (-376.1, 106.6), 116.8, 1, 5)
    speaker(O, (-365.6, 95.7), 130.0)
    speaker(O, (-378.6, 95.6), 116.8)
    toilet(O, (-362.6, 90.5), 130.0)
    shelter(O, (-360.5, 87.4), 130.0)
    campole(O, (-399.7, 151.4), 108.8, -1, 6.4)
    # the loop inside T6: the tower, the marshals' roof and its white cabinet on the island, a lamp case at the road's edge, a small white board before the rail's orange end (sprint from the air)
    timing(O, (-364.2, 234.5), -18.5)
    loophut(O, (-379.4, 266.0), -70.4)
    o = O((-373.9, 253.7), -66.0)
    o.box("grey", -0.62, 0.62, -0.55, 0.55, -0.1, 0.08)
    o.box("white", -0.48, 0.48, -0.40, 0.40, 0.08, 1.42)
    o.box("offwhite", -0.54, 0.54, -0.46, 0.46, 1.42, 1.48, bottom=True)
    o.box("grey", -0.40, -0.02, -0.412, -0.40, 0.20, 1.30)
    o.box("grey", 0.02, 0.40, -0.412, -0.40, 0.20, 1.30)
    lightcase(O, (-371.0, 244.9), -72.0)
    wallboards(O, [(-373.5, 292.8), (-374.1, 293.7)], 1, 1.0)
    # along the road inside T7's wall, metres from the wall's start (sprint from the air): three quad bikes and a net frame by the way in, the recovery telehandler, three barrels, at the far end a blue toilet
    from raceweek import loader, toilet as toilet_

    d = np.array([0.591, -0.806])
    n = np.array([-0.806, -0.591])
    at7 = lambda l, q: tuple(
        np.array([-345.1, 231.0])
        + d * l
        + n
        * (
            q
            + np.interp(
                l,
                (0, 2.2, 4.6, 7, 10.6, 20, 27, 32.4, 40.2, 60, 80, 100, 108.6, 120),
                (-0.04, 0.09, 0.25, 0.42, 0.72, 0.56, 0.24, 0.07, -0.08, -0.04, 0.36, 0.81, 0.93, 0.98),
            )
        )
    )
    for l, q, t, c in ((13.4, 1.45, 4.0, "navy"), (15.8, 1.55, -6.0, "dark"), (18.2, 1.40, 183.0, "navy")):
        quad(O(at7(l, q), -53.7 + t), c)
    netframe(O, at7(10.6, 1.05), -53.7)
    loader(O(at7(27.0, 2.05), 126.3))
    [bin_(O(at7(l, 0.80), 0.0)) for l in (32.4, 33.3, 40.2)]
    toilet_(O(at7(108.6, 1.20), 216.3))
    # the back straight's last two openings: a round sign where the next wall starts, the marshals' white roof behind the wall before the gantry (walk 818-834 s)
    corner(O, (541.54, 66.99), -61.4, 1, 8)
    corner(O, (615.06, -44.16), -62.4, 1, 9)
    shelter(O, (597.3, -19.97), -61.4)
    h = lambda x, y: B.ground(*B.local(np.array([[x, y]]))[0])
    c, a = np.array([737.3, -421.0]), np.radians(136.0)
    f = c + 2.35 * np.array([np.sin(a), -np.cos(a)])  # the tent's floor lies at the ground on its track side
    tent(O, tuple(c), 136.0, h(*f) - h(*c))
    screen(O, (744.9, -436.2), 143.0)


def petrol(O):
    """the petrol station in the ring road's bend behind T11 (sprint from the air, satellite picture): a pale canopy with one rounded side and a plain red rim on four white posts, two islands with pumps, the glazed shop along the offices, the sign by the road. No brand"""
    from shapely.geometry import Polygon

    o = O((54.0, 431.0), 0.0)
    q = Polygon([(-11.3, -0.5), (1.3, 10.8), (12.6, -5.0), (-4.0, -12.2)])
    r = (
        q.buffer(-3.6)
        .buffer(3.6, quad_segs=7)
        .union(q.intersection(Polygon([(-14, 2), (-3, -15), (3.4, -10.9), (-7.4, 6.4)])))
        .buffer(0.01)
    )
    ring = lambda d: [tuple(c) for c in r.buffer(d, join_style=2).simplify(0.02).exterior.coords[:-1]]
    h = 5.45
    prism(o, "maroon", ring(0), h, h + 1.10, bottom=False)
    prism(o, "white", ring(0.10), h + 1.10, h + 1.32, top="pale")
    o.face("offwhite", [(*c, h + 0.02) for c in ring(-0.02)], (0, 0, 99))
    prism(o, "white", ring(0.04), h - 0.10, h + 0.06, bottom=True)
    u = np.array([0.5293, -0.8484])
    w = np.array([0.8484, 0.5293])
    at = lambda a, b: tuple(np.array([-7.65, -6.35]) + u * a + w * b)  # a along the shop's side, b away from it
    for b in (1.6, 8.6):
        T = O((54.0 + at(0, b)[0], 431.0 + at(0, b)[1]), np.degrees(np.arctan2(u[1], u[0])))
        T.box("grey", -5.2, 5.2, -0.55, 0.55, -0.1, 0.18)
        for x in (-4.2, 4.2):
            T.box("white", x - 0.28, x + 0.28, -0.28, 0.28, 0.1, h)
            T.box("maroon", x - 0.31, x + 0.31, -0.31, 0.31, 0.18, 1.05)
        for x in (-1.9, 1.9):
            T.box("offwhite", x - 0.55, x + 0.55, -0.30, 0.30, 0.18, 1.75)
            T.box("maroon", x - 0.58, x + 0.58, -0.33, 0.33, 1.75, 2.10, bottom=True)
            for y in (-1, 1):
                T.box("dark", x - 0.36, x + 0.36, *sorted((y * 0.30, y * 0.325)), 1.12, 1.58)
                T.box("dark", x + 0.40, x + 0.50, *sorted((y * 0.30, y * 0.42)), 0.55, 1.45)
    S = O((44.0, 423.2), np.degrees(np.arctan2(u[1], u[0])))
    L, D = 8.4, 2.05  # y+ = towards the pumps
    S.box("offwhite", -L, L, -D, D, -0.3, 3.35)
    S.box("maroon", -L - 0.12, L + 0.12, -D - 0.02, D + 0.55, 3.35, 3.95, bottom=True, top="grey")
    S.box("grey", -L - 0.06, L + 0.06, -D - 0.06, D + 0.06, -0.3, 0.12)
    S.box("glass", -L + 0.5, L - 2.6, D, D + 0.03, 0.45, 2.85)
    [S.box("white", x - 0.05, x + 0.05, D, D + 0.07, 0.12, 2.95) for x in np.linspace(-L + 0.5, L - 2.6, 7)]
    S.box("white", -L + 0.45, L - 2.55, D, D + 0.07, 2.85, 2.95)
    S.box("steel", L - 1.9, L - 0.9, D, D + 0.05, 0.12, 2.25)
    P = O((33.2, 456.6), 62.0)
    P.box("grey", -1.3, 1.3, -0.45, 0.45, -0.2, 0.22)
    P.box("dark", -0.95, 0.95, -0.17, 0.17, 0.22, 2.9)
    P.box("maroon", -1.05, 1.05, -0.22, 0.22, 2.9, 4.1, bottom=True)
    P.box("white", -1.05, 1.05, -0.22, 0.22, 4.1, 7.0)
    for y in (-1, 1):
        [P.box("offwhite", -0.70, 0.70, *sorted((y * 0.17, y * 0.19)), z, z + 0.42) for z in (0.62, 1.20, 1.78, 2.34)]
    for (x, y), a in (((64.5, 411.0), 60.0), ((68.2, 405.6), 58.0)):
        B_ = O((x, y), a)
        B_.box("offwhite", -2.4, 2.4, -0.05, 0.05, -0.05, 0.012)


def materials(w, tx, png, Image, ImageDraw):
    from PIL import ImageFont

    im = Image.new("RGB", (256 * NS, 256), (238, 239, 236))
    d = ImageDraw.Draw(im)
    f = ImageFont.truetype("DejaVuSans-Bold.ttf", 74)
    for k, t in enumerate(("MP15", "MP14", "MP16", "MP18", "MP3", "MP5", "MP1", "MP10", "MP12", "MP13")):
        d.ellipse((k * 256 + 8, 8, k * 256 + 247, 247), fill=(34, 74, 158))
        d.ellipse((k * 256 + 22, 22, k * 256 + 233, 233), outline=(238, 239, 236), width=5)
        d.text((k * 256 + 128, 126), t, font=f, fill=(244, 245, 243), anchor="mm")
    # the ovals of the posts between two sectors: the cell is squeezed to 1.12 x .67 m on the wall, so the letters stand 1.67 times as tall here
    for k, t in ((10, "MP11.6"), (11, "MP12.3")):
        q = Image.new("RGB", (428, 256), (240, 241, 240))
        e = ImageDraw.Draw(q)
        e.ellipse((3, 3, 425, 253), outline=(206, 210, 216), width=5)
        e.text((214, 126), t, font=ImageFont.truetype("DejaVuSans-Bold.ttf", 88), fill=(40, 48, 96), anchor="mm")
        im.paste(q.resize((256, 256), Image.LANCZOS), (k * 256, 0))
    # the tower's panel, 3.1 x 9.2 m: painted words and numbers on the left, the unlit light field for the cars' numbers on the right
    W, H = 384, 1136
    q = Image.new("RGB", (W, H), (17, 20, 30))
    e = ImageDraw.Draw(q)
    f1, f2 = (ImageFont.truetype("DejaVuSans-Bold.ttf", z) for z in (44, 58))
    for x in range(0, W, 48):
        e.line((x, 0, x, H), fill=(22, 26, 37), width=2)
    for y in range(0, H, 87):
        e.line((0, y, W, y), fill=(24, 28, 40), width=2)
    for y0, y1 in ((22, 80), (104, 162), (268, 1120)):
        e.rectangle((176, y0, 360, y1), fill=(11, 12, 19))
    for y in range(276, 1120, 12):
        e.line((178, y, 358, y), fill=(17, 17, 26), width=3)
    e.text((26, 51), "LAP", font=f1, fill=(226, 230, 233), anchor="lm")
    e.text((26, 134), "TIME", font=f1, fill=(226, 230, 233), anchor="lm")
    e.text((26, 216), "Pos", font=f1, fill=(226, 230, 233), anchor="lm")
    e.text((176, 216), "Car No.", font=f1, fill=(226, 230, 233), anchor="lm")
    for k in range(10):
        e.text((96, 301 + k * 87), str(k + 1), font=f2, fill=(236, 239, 241), anchor="mm")
    return {
        "bmpsign": w.material("Bld_Post_Sign", (1, 1, 1), 0.5, tex=tx(png(im))),
        "bmptimes": w.material("Bld_Timing_Panel", (1, 1, 1), 0.45, tex=tx(png(q))),
    }
