"""Everything bolted to the RS 5 DTM's shell: the front (splitter, radiator duct, grille, lamps, flick boxes, louvres),
the sides (barge boards, shoeboxes, exhaust, mirrors), the rear (diffuser, bumper beam, corner panels, lamps), the wing,
aerials and wiper. Metres, in the regulations' frame of field.py: x rearward from the front axle, y to the right, z up
from the reference plane.

Sizes the 2019 DTM regulations give are marked [regs]; the others are measured on photographs of the 2019 car (outlines.py
says how) or, where nothing shows them, drawn to fit."""
from __future__ import annotations

import math

import numpy as np

import field as F
import outlines as O
from kit import CK, XZ, YZ, bead, lay, normals_at, recess, resample, seat, skin, weld

g_box, g_cyl, g_rev, g_tube, g_prism, g_loft, g_grid, g_join, xf = CK.g_box, CK.g_cyl, CK.g_rev, CK.g_tube, CK.g_prism, CK.g_loft, CK.g_grid, CK.g_join, CK.xf


def plate(poly, y, t, bevel=0.0015):
    """An outline in (x, z), `t` thick, its outer face at y"""
    return CK.tf(xf((0, y, 0), XZ), g_prism(poly, 0, t, bevel)[0]), g_prism(poly, 0, t, bevel)[1]


def slab(poly, x0, x1, bevel=0.0015):
    """An outline in (y, z) from x0 to x1"""
    V, f = g_prism(poly, x0, x1, bevel)
    return CK.tf(xf((0, 0, 0), YZ), V), f


def wall(path, z0, z1, t, n_z=1):
    """An upright panel along a plan path [(x, y)]; z0 and z1 numbers or one per point"""
    P = np.asarray(path, dtype=float)
    z0, z1 = np.broadcast_to(z0, len(P)), np.broadcast_to(z1, len(P))
    d = np.gradient(P, axis=0)
    n = np.stack([d[:, 1], -d[:, 0]], 1) / np.linalg.norm(d, axis=1, keepdims=True)
    n *= np.sign((n[:, 1]).sum() or 1)                                          # outward: +y
    Q = P - n * t
    rings = [[(P[i, 0], P[i, 1], z0[i]), (P[i, 0], P[i, 1], z1[i]), (Q[i, 0], Q[i, 1], z1[i]), (Q[i, 0], Q[i, 1], z0[i])] for i in range(len(P))]
    return g_loft(rings)


def symmetric(half):
    """A plan outline given for y >= 0 from the nose to the tail, closed over the centre line, counter-clockwise"""
    h = [tuple(p) for p in half]
    return np.array(h + [(x, -y) for x, y in h[::-1] if abs(y) > 1e-9])


# ---------------------------------------------------------------------------------------------------------------
# Floor
# ---------------------------------------------------------------------------------------------------------------
def diffuser_z(x):
    """The diffuser's underside: from the flat floor to 141 mm at its trailing edge [regs: 105 to 141 mm]"""
    t = np.clip((np.asarray(x, dtype=float) - 2.96) / (F.DIFFUSER_X - 2.96), 0, 1)
    return 0.141 * (0.55 * t ** 1.5 + 0.45 * t)


def floor(k):
    # splitter: the maximum contour R2000 / R300 at x = -925 [regs, Z15]
    y = np.concatenate([np.linspace(0, 0.66, 12), np.linspace(0.70, 0.958, 14)])
    lip = [(float(F.contour_front(v)), float(v)) for v in y]
    k.add("carbon", g_prism(symmetric(lip + [(-0.40, 0.962), (-0.36, 0.60)]), -0.004, 0.0125, 0.005), side=0, angle=30)
    # the lip's upturned rim, and the flat floor with its cut-outs for the wheels
    outline = [(-0.42, 0.585), (0.38, 0.585), (0.425, 0.93), (0.47, 0.956), (2.28, 0.956), (2.335, 0.93), (2.36, 0.575), (3.02, 0.575)]
    k.add("carbon", g_prism(symmetric([(-0.42, 0.0)] + outline + [(3.02, 0.0)]), -0.004, 0.006, 0.0015), side=0)
    k.add("carbon", wall([(0.425, 0.957), (0.60, 0.960), (2.20, 0.960), (2.28, 0.957)], -0.004, 0.020, 0.004))
    # skid block, x = 75 to 2530 [regs], down to the skid plane 30 mm under the floor
    k.add("wood", g_prism(symmetric([(0.075, 0.0), (0.075, 0.13), (0.20, 0.20), (2.42, 0.20), (2.53, 0.15), (2.53, 0.0)]), -0.0245, -0.004, 0.003), side=0)
    for x in (0.16, 0.95, 1.70, 2.44):                                          # titanium skids set in it
        k.add("steel", g_box((0.11, 0.06, 0.006), 0.002), xf((x, 0.09, -0.0265)))
    # diffuser: 12 stations of a shaped sheet, side fences and four strakes
    xs = np.linspace(2.96, F.DIFFUSER_X, 14)
    zs = diffuser_z(xs)
    poly = [(x, z) for x, z in zip(xs, zs)] + [(x, z + 0.006) for x, z in zip(xs[::-1], zs[::-1])]
    k.add("carbon", plate(poly, 0.575, 1.15, 0), side=0, angle=30)
    fence = lambda x0, lo: [(x0, float(diffuser_z(x0)) - 0.002)] + [(x, float(diffuser_z(x)) + 0.002) for x in np.linspace(x0 + 0.05, 3.785, 9)][::1] \
        + [(3.785, 0.040 + lo), (3.72, 0.020 + lo), (3.45, 0.004 + lo), (x0 + 0.03, -0.002)]
    for y, x0 in ((0.200, 3.08), (0.385, 3.04)):
        k.add("carbon", plate(fence(x0, 0.0)[::-1], y, 0.004, 0.001))
    # the outer fences stand up to the bumper beam and carry a foot
    k.add("carbon", plate([(3.00, -0.002), (3.42, 0.000), (3.745, 0.020), (3.795, 0.045), (3.800, 0.315), (3.70, 0.330), (3.44, 0.250), (3.05, 0.08)][::1], 0.586, 0.006, 0.0015))
    k.add("carbon", g_box((0.34, 0.036, 0.004), 0.001), xf((3.58, 0.600, 0.012), CK.rot("y", -4)))
    # the trailing beam: a flat 38 mm face right across
    k.add("carbon", plate([(3.735, 0.150), (3.800, 0.141), (3.806, 0.150), (3.798, 0.183), (3.788, 0.185), (3.745, 0.160)], 0.580, 1.16, 0.0015), side=0)


# ---------------------------------------------------------------------------------------------------------------
# Front
# ---------------------------------------------------------------------------------------------------------------
LAMP_D = np.array([0.72, -0.69, 0.0])                         # into the lamp, square to its corner of the nose


def lamp_uv(a, z):
    """Points on the lamp's cutting plane: a along the corner (outlines._corner), z up"""
    a, z = np.broadcast_arrays(np.asarray(a, float), np.asarray(z, float))
    c = O._corner / np.linalg.norm(O._corner)
    base = np.array([-0.60, 0.62, 0.0])
    s = a - base @ c
    P = base + s[..., None] * c
    P = np.array(P)
    P[..., 2] = z
    return P


def inset(P, r):
    return O.Outline._inset(np.asarray(P), r)


def front(k, zones):
    # --- grille: carbon frame flush with the skin, woven mesh 14 mm behind it, two ducts ---------------------------------
    V, T, _ = zones["grille"]
    mesh, walls = recess(V, T, lambda P: P + [0.014, 0, 0])
    k.add("mesh", mesh, solid=False, angle=60)
    k.add("carbon", walls, solid=False, angle=20)
    at_nose = lambda d: (lambda G: np.stack([np.full(len(G), -0.80), G[:, 0], G[:, 1]], 1))(O.offset_points(O.GRILLE, d))
    k.add("carbon", _collar(at_nose(0.003), at_nose(-0.017), (1, 0, 0), 0.0035, 0.018), side=0, angle=30)
    k.add("badge", _collar(at_nose(0.0050), at_nose(0.0010), (1, 0, 0), 0.0050, 0.004), side=0, angle=30)
    # air inlets in the mesh's outer thirds (the regulations allow 56,000 mm2 within |y| < 395 mm); the middle is blanked
    para = np.array([(0.118, 0.352), (0.350, 0.352), (0.405, 0.398), (0.345, 0.452), (0.165, 0.455)])
    on = lambda yz, back: skin(np.stack([np.full(len(yz), -0.80), yz[:, 0], yz[:, 1]], 1), (1, 0, 0)) + [back, 0, 0]
    rim_a, rim_b = on(resample(para, 48, closed=True), 0.0075), on(resample(inset(para, 0.009), 48, closed=True), 0.0075)
    k.add("carbon", _band(rim_a, rim_b), solid=False)
    k.add("carbon", _band(on(resample(para, 48, closed=True), 0.0135), rim_a), solid=False)
    k.add("carbon", _band(rim_b, on(resample(inset(para, 0.009), 48, closed=True), 0.0130)), solid=False)
    back = on(resample(inset(para, 0.009), 48, closed=True), 0.0132)
    k.add("void", (np.vstack([back, back.mean(0)[None]]), [(i, (i + 1) % 48, 48) for i in range(48)]), solid=False)
    lo = lambda z: np.interp(z, [0.352, 0.455], [0.118, 0.165]) + 0.010
    hi = lambda z: np.interp(z, [0.352, 0.398, 0.452], [0.350, 0.405, 0.345]) - 0.010
    for z in np.arange(0.368, 0.446, 0.0128):                                   # the duct's blades
        q = on(np.stack([np.linspace(lo(z), hi(z), 8), np.full(8, z)], 1), 0.0105)
        k.add("steel_dark", CK.g_ribbon(q, (-1, 0, -0.5), 0.0045, 0.0012))
    # --- four rings (their own node, so they can be taken off): 63 mm rings, 195 mm across --------------------------------
    rings(k, -0.80, 0.545, (1, 0, 0), 0.0630, 0.0440, "BADGE_RINGS_FRONT")

    # --- headlamps: a dark housing 55 mm deep, two projectors, the segmented matrix frame, a clear lens over all ----------
    V, T, _ = zones["headlamp"]
    floor_, walls = recess(V, T, lambda P: P + LAMP_D * 0.055 / np.linalg.norm(LAMP_D))
    k.add("lamp_housing", floor_, solid=False)
    k.add("lamp_housing", walls, solid=False, angle=20)
    out = O.offset_points(O.HEADLAMP, 0.0, step=0.05)
    ring = resample(O.offset_points(O.HEADLAMP, -0.011, step=0.05), 150, closed=True)
    tight = np.array([ring[i] + 0.0095 * v for i, v in enumerate(_inward(ring))])
    sk = lambda uv, depth: skin(lamp_uv(uv[:, 0], uv[:, 1]), LAMP_D) + LAMP_D * depth / np.linalg.norm(LAMP_D)
    # the daytime light: a bright band along the lamp's top edge and round its outer end, broken into segments
    mid = out.mean(0)
    top = (ring[:, 1] > np.interp(ring[:, 0], [out[:, 0].min(), out[:, 0].max()], [0.470, 0.505])) | (ring[:, 0] > out[:, 0].max() - 0.028)
    A, B = sk(ring, 0.010), sk(tight, 0.012)
    seg = 0
    for i in range(len(ring)):
        j = (i + 1) % len(ring)
        if top[i] and top[j]:
            quad = np.array([A[i], A[j], B[j], B[i]])
            t = 0.10 if i % 6 == 5 else 0.0                                    # a hairline between each six
            quad[1] += (quad[0] - quad[1]) * t
            quad[2] += (quad[3] - quad[2]) * t
            k.add("light_front", (quad, [(0, 1, 2, 3)]), solid=False)
            seg += 1
    trim = lambda uv0, uv1, d0, d1, m: k.add(m, _band(sk(uv0, d0), sk(uv1, d1)), solid=False, angle=25)
    edge = np.array([ring[i] - 0.0115 * v for i, v in enumerate(_inward(ring))])
    trim(edge, ring, 0.002, 0.010, "black")
    trim(tight, np.array([ring[i] + 0.017 * v for i, v in enumerate(_inward(ring))]), 0.012, 0.026, "lamp_housing")
    # projectors: 58 mm lenses in stepped bezels, and three matrix cells beside them
    for a, z, r in ((0.252, 0.509, 0.0265), (0.168, 0.499, 0.0235)):
        p = sk(np.array([[a, z]]), 0.024)[0]
        Mx = CK.frame(p, -LAMP_D + np.array([-0.25, 0, 0]), (0, 0, 1))
        k.add("lamp_chrome", g_rev([(-0.03, r * 1.22), (0.004, r * 1.22), (0.006, r * 1.16), (0.004, r * 1.08), (-0.012, r * 1.02), (-0.03, r * 0.98)], 32), Mx)
        k.add("projector", g_rev([(-0.012, r)] + [(-0.012 + 0.022 * math.sin(t), r * math.cos(t)) for t in np.linspace(0.15, 1.45, 8)] + [(0.010, 0.0)], 32), Mx, angle=60)
        k.add("light_front", g_rev([(-0.014, r * 0.55), (-0.013, 0.0)], 20), Mx)
    for i in range(5):
        p = sk(np.array([[0.020 + 0.021 * i, 0.4655 + 0.0010 * i]]), 0.020)[0]
        k.add("lamp_chrome", g_box((0.012, 0.017, 0.010), 0.002), CK.frame(p, -LAMP_D, (0, 0, 1)))
    k.add("lamp_lens", (V, [tuple(t) for t in T]), solid=False, angle=60)

    # --- under the design line: the radiator's duct on the centre line, vanes beside it, dark channels -------------------
    k.add("void", slab([(-0.655, 0.008), (0.655, 0.008), (0.655, 0.276), (-0.655, 0.276)], -0.44, -0.425, 0), side=0)
    outer = [(-0.200, 0.022), (0.200, 0.022), (0.188, 0.262), (-0.188, 0.262)]
    face = lambda y, z: (-0.842 + 0.05 * (0.262 - z) / 0.24 + 0.18 * y * y, y, z)
    P = [face(y, z) for y, z in outer]
    corners = resample(np.array(P), 48, closed=True)
    k.add("carbon", g_tube(np.vstack([corners]), 0.0075, 8, closed=True), side=0, angle=60)
    k.add("carbon", g_tube([face(0, 0.024), face(0, 0.262)], 0.005, 8), side=0, angle=60)
    k.add("carbon", g_tube([face(-0.194, 0.105), face(0.194, 0.105)], 0.005, 8), side=0, angle=60)
    gy, gz = np.meshgrid(np.linspace(-1, 1, 13), np.linspace(0, 1, 7), indexing="ij")
    half = 0.198 - 0.012 * gz
    sheet = np.stack([face(gy * half, 0.024 + 0.236 * gz)[0] + 0.010, gy * half, 0.024 + 0.236 * gz], -1)
    k.add("mesh", g_grid(sheet[::-1]), side=0, solid=False)
    # duct walls back to the cooler
    for a, b in ((0, 1), (1, 2), (2, 3), (3, 0)):
        p, q = np.array(P[a]), np.array(P[b])
        k.add("void", (np.array([p, q, q * [0, 1, 1] + [-0.45, 0, 0], p * [0, 1, 1] + [-0.45, 0, 0]]), [(0, 1, 2, 3)]), side=0, solid=False)
        k.add("void", (np.array([p, q, q * [0, 1, 1] + [-0.45, 0, 0], p * [0, 1, 1] + [-0.45, 0, 0]]), [(3, 2, 1, 0)]), side=0, solid=False)
    # towing eye on its plate [regs: a towing eye front and rear]
    k.add("carbon", g_box((0.02, 0.085, 0.075), 0.006), xf((-0.848, 0, 0.060)), side=0)
    k.add("tow", g_tube([(-0.852, 0.022 * math.sin(a), 0.070 + 0.026 * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 24, endpoint=False)], 0.0055, 8, closed=True), side=0, angle=60)
    # vanes from the duct to the flick boxes
    def vane(y, w):
        c = 0.20 - 0.05 * w
        s = np.array([(0, 0.0), (0.10, 0.016), (0.35, 0.026), (0.7, 0.020), (1, 0.004), (1, 0.0), (0.7, 0.008), (0.35, 0.006), (0.1, -0.004)])
        x0 = float(F.contour_front(y)) + 0.075
        return [(x0 + u * c, y, 0.118 + 0.030 * w + 0.055 * u + v) for u, v in s]
    ys = np.linspace(0.198, 0.652, 9)
    k.add("carbon", g_loft([vane(y, (y - 0.198) / 0.454) for y in ys]), angle=50)
    k.add("carbon", g_loft([[(p[0] + 0.03, p[1], p[2] + 0.075) for p in vane(y, (y - 0.198) / 0.454)] for y in ys]), angle=50)
    k.add("carbon", plate([(-0.83, 0.012), (-0.45, 0.012), (-0.45, 0.274), (-0.80, 0.274)], 0.204, 0.006, 0.001))

    # --- flick boxes: a curved dive plane, the closing edge of the skirt opening ------------------------------------------
    yp = np.linspace(0.670, 0.9705, 60)
    plan = np.vstack([np.stack([F.contour_front(yp, 0.022), yp], 1), [(-0.42, 0.971)]])
    plan = resample(plan, 26)
    t = np.linspace(0, 1, 26)
    d = np.gradient(plan, axis=0)
    n = np.stack([-d[:, 1], d[:, 0], 0 * t], 1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    s = np.column_stack([plan, 0.092 + 0.030 * t + 0.132 * t ** 2.4])
    w = 0.016 + 0.036 * np.sin(np.pi * np.clip(t * 0.93 + 0.05, 0, 1)) ** 0.8
    top_, bot = s - n * 0.004, s + n * w[:, None] + np.array([0, 0, 0.010])
    limit = np.minimum(bot[:, 1], 0.9745)
    bot[:, 1] = limit
    k.add("carbon", weld(g_join(g_grid(np.stack([top_, bot], 1)), g_grid(np.stack([bot - [0, 0, 0.005], top_ - [0, 0, 0.005]], 1)),
                                g_grid(np.stack([bot, bot - [0, 0, 0.005]], 1)))), angle=40)

    # --- six louvres over each front wheel (x -184 to 116 mm, y 856 to 963 mm) --------------------------------------------
    xs = np.linspace(-0.188, 0.070, 6)
    slot = np.stack(np.meshgrid(np.linspace(-0.196, 0.124, 14), np.linspace(0.856, 0.9625, 2), indexing="ij"), -1)
    k.add("void", lay(np.dstack([slot, np.full(slot.shape[:2], 0.70)])[:, ::-1], (0, 0, -1), 0.0006), solid=False)
    for x in xs:
        u = np.linspace(0, 1, 6)
        prof = [(x + 0.052 * v, 0.021 * v ** 0.62) for v in u]
        z0 = float(F.front_box_top(np.array([x]), np.array([0.9]))[0])
        z1 = float(F.front_box_top(np.array([x + 0.052]), np.array([0.9]))[0])
        base = lambda px: z0 + (z1 - z0) * (px - x) / 0.052
        rows = [[(px, 0.857, base(px) + h), (px, 0.9635, base(px) + h), (px, 0.9635, base(px) + h - 0.0025), (px, 0.857, base(px) + h - 0.0025)] for px, h in prof]
        k.add("carbon", g_loft(rows), angle=40)
    for y in (0.857, 0.9635):
        k.add("carbon", bead([(x, y, 0.70) for x in np.linspace(-0.196, 0.124, 12)], (0, 0, -1), 0.003, 0.012), angle=40)

    # --- bonnet outlets: the duct's floor rises to the skin at the back, a guide vane down the middle ---------------------
    V, T, _ = zones["vent"]
    depth = lambda x: 0.105 * np.clip((0.400 - x) / 0.76, 0, 1) ** 0.9 + 0.002
    fl, walls = recess(V, T, lambda P: P - np.stack([0 * P[:, 0], 0 * P[:, 0], depth(P[:, 0])], 1))
    k.add("carbon", fl, solid=False, angle=60)
    k.add("carbon", walls, solid=False, angle=20)
    for (xa, ya), (xb, yb) in (((-0.350, 0.325), (0.330, 0.490)), ((-0.355, 0.240), (0.10, 0.375)), ((-0.350, 0.410), (0.16, 0.515))):
        X = np.linspace(xa, xb, 14)
        Y = np.interp(X, [xa, xb], [ya, yb])
        top_ = skin(np.stack([X, Y, np.full(14, 0.9)], 1), (0, 0, -1), reach=0.6)
        z1 = top_[:, 2] - 0.003
        z0 = top_[:, 2] - depth(X)
        k.add("carbon", wall(np.stack([X, Y], 1), z0 - 0.002, np.maximum(z1, z0), 0.0025))
    lip = resample(np.array([(-0.369, 0.150, 0.9), (-0.361, 0.492, 0.9)]), 14)
    k.add("carbon", bead(lip, (0, 0, -1), 0.012, 0.004), angle=40)

    # --- quick-release latches beside the lamps, bonnet pins ---------------------------------------------------------------
    for x, y, z in ((-0.72, 0.655, 0.375),):
        fr = seat((x, y, z), (0.75, -0.66, 0), (0, 0, 1))
        k.add("void", g_prism(CK.rounded_rect(0.086, 0.017, 0.006), -0.004, 0.0008), fr)
        k.add("steel", g_prism(CK.rounded_rect(0.070, 0.007, 0.003), 0.0, 0.0035, 0.001), fr)
    for x, y in ((-0.60, 0.33), (0.33, 0.12)):
        fr = seat((x, y, 0.9), (0, 0, -1), (1, 0, 0))
        fr2 = CK.frame(fr[:3, 3], fr[:3, 2])
        k.add("steel", g_rev([(0, 0.013), (0.0016, 0.0125), (0.0018, 0.008), (0.001, 0.0075), (0.001, 0.0)], 20), fr2)


def _inward(ring):
    """Unit vectors into a closed anticlockwise outline at each of its points"""
    d = np.roll(ring, -2, 0) - np.roll(ring, 2, 0)
    n = np.stack([-d[:, 1], d[:, 0]], 1)
    return n / np.linalg.norm(n, axis=1, keepdims=True)


def _collar(outer, inner, d, proud, deep):
    """A flat frame on the skin between two outlines, standing proud and reaching `deep` in at its inner edge"""
    n = resample(inner, len(outer), closed=True)
    # pair the points by where they are, not by arc length
    j = [int(np.argmin(((inner - p) ** 2).sum(1))) for p in outer]
    n = inner[j]
    a, b = skin(outer, d), skin(n, d)
    na, nb = normals_at(a), normals_at(b)
    d = np.asarray(d, float)
    R = [a - na * 0.002, a + na * proud, b + nb * proud, b + d * deep]
    m = len(a)
    V = np.vstack(R)
    return weld((V, [(r * m + i, r * m + (i + 1) % m, (r + 1) * m + (i + 1) % m, (r + 1) * m + i) for r in range(3) for i in range(m)]))


def _band(A, B):
    """A closed strip between two rings of points; A is the outer one, seen from outside anticlockwise"""
    n = len(A)
    return np.vstack([A, B]), [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]


def rings(k, x, z, d, dia, pitch, name):
    """Four interlaced rings on the skin: 3.1 diameters across"""
    V, faces = [], []
    r, w = dia / 2 - 0.0035, 0.0035
    geos = []
    for i in range(4):
        yc = (i - 1.5) * pitch
        a = np.linspace(0, 2 * np.pi, 40, endpoint=False)
        geos.append(bead(np.stack([np.full(40, x), yc + r * np.cos(a), z + r * np.sin(a) * 1.0], 1), d, 2 * w, 0.0042 + 0.0004 * (i % 2), closed=True))
    k.add("badge", g_join(*geos), side=0, angle=30, name=name)


# ---------------------------------------------------------------------------------------------------------------
# Sides
# ---------------------------------------------------------------------------------------------------------------
def sides(k, zones_right):
    # barge board behind the front wheel: a flat panel whose top edge runs on over the side duct's rounded mouth
    lean = lambda V, x0, y0, x1, y1: V + np.stack([0 * V[:, 0], y0 + (y1 - y0) * (V[:, 0] - x0) / (x1 - x0), 0 * V[:, 0]], 1)
    front_ = [(0.435, 0.005), (0.990, 0.005), (1.002, 0.030), (1.006, 0.120), (1.012, 0.165), (1.028, 0.200), (1.058, 0.226), (1.105, 0.242), (1.30, 0.252), (1.30, 0.264), (0.435, 0.264)]
    V, f = plate(front_, 0.0, 0.007, 0.002)
    k.add("livery_side", (lean(V, 0.435, 0.957, 1.30, 0.898), f))
    # the shelf over them, along the design line at z = 275 [regs]
    shelf = [(0.40, 0.60), (0.415, 0.90), (0.435, 0.957), (1.30, 0.900), (1.33, 0.882), (1.50, 0.874),
             (1.54, 0.886), (2.365, 0.969), (2.37, 0.60)]
    k.add("carbon", g_prism(np.array(shelf), 0.263, 0.2755, 0.003))
    # shoebox ahead of the rear wheel
    box_ = [(2.365, 0.005), (2.365, 0.264), (1.540, 0.264), (1.540, 0.254), (1.625, 0.246), (1.672, 0.226), (1.700, 0.190), (1.712, 0.150), (1.722, 0.080), (1.730, 0.005)]
    V, f = plate(box_[::-1], 0.0, 0.007, 0.002)
    k.add("livery_side", (lean(V, 1.54, 0.888, 2.365, 0.970), f))
    nose = [(1.80, 0.62), (1.752, 0.78), (1.728, 0.865)]
    k.add("carbon", wall(nose + [(1.730, 0.900)], 0.005, 0.264, 0.006), angle=50)
    V, T, _ = zones_right["outlet"]
    fl, walls = recess(V, T, lambda P: P * [1, 0, 1] + [-0.02, 0, 0] + np.stack([0 * P[:, 0], P[:, 1] - 0.055, 0 * P[:, 0]], 1))
    k.add("void", fl, solid=False)
    k.add("void", walls, solid=False, angle=20)
    k.add("carbon", g_box((0.006, 0.36, 0.26)), xf((2.365, 0.785, 0.134)))
    # the duct between them: curved turning vanes, a stay
    for x, y in ((1.16, 0.80), (1.42, 0.78)):
        a = np.linspace(0, 1, 7)
        k.add("carbon", wall(np.stack([x + 0.24 * a, y - 0.15 + 0.17 * a ** 0.6], 1), 0.006, 0.262, 0.004), angle=50)
    k.add("steel", g_tube([(1.325, 0.868, 0.268), (1.350, 0.935, 0.006)], 0.0035, 8), angle=60)
    k.add("steel", g_cyl(0.007, 0.010, 10, 0.002), xf((1.350, 0.935, 0.006)))

    # exhaust, right side only: 110 mm oval end cut flush with the door, two passages, flowing out at 45 degrees [regs]
    V, T, _ = zones_right["exhaust_hole"]
    c = V.mean(0)
    inner, walls = recess(V, T, lambda P: P + [-0.075, -0.080, 0.0])
    k.add("titanium", walls, side=0, solid=False, angle=40)
    # the bore turns out of sight 60 mm in: closed there, black with soot
    k.add("void", (V + [-0.030, -0.052, 0.0], [tuple(t) for t in T] + [tuple(t[::-1]) for t in T]), side=0, solid=False)
    k.add("void", inner, side=0, solid=False)
    a = np.linspace(0, 2 * np.pi, 41)
    rim = skin(np.stack([1.513 + 0.090 * np.cos(a[:-1]), np.full(40, 1.0), 0.364 + 0.065 * np.sin(a[:-1])], 1), (0, -1, 0))
    k.add("titanium", CK.g_ribbon(np.vstack([rim, rim[:1]]) + [0, 0.001, 0], normals_at(np.vstack([rim, rim[:1]])), 0.007, 0.006), side=0, angle=50)
    k.add("titanium", (np.array([c + [0.0, -0.004, 0.058], c + [0.0, -0.004, -0.058], c + [-0.075, -0.084, -0.058], c + [-0.075, -0.084, 0.058]]), [(0, 1, 2, 3), (3, 2, 1, 0)]), side=0, solid=False)

    # mirrors: a wedge housing on two thin stays off the door's crest, inside the regulations' box (x 650-1150, z 560-900)
    def section(y, s, dx):
        n = 24
        out = []
        for i in range(n):
            a = 2 * math.pi * i / n
            ca, sa = math.cos(a), math.sin(a)
            hx, hz = 0.058 * s, 0.049 * s
            x = hx * (abs(ca) ** 0.45) * np.sign(ca) if ca > 0 else hx * 1.15 * ca
            zz = hz * abs(sa) ** 0.55 * np.sign(sa) * (1.0 if ca > 0 else 0.62 + 0.38 * (1 + ca))
            out.append((0.905 + dx + x, y, 0.838 + zz + 0.10 * (y - 0.87)))
        return out
    st = [(0.788, 0.55, 0.010), (0.792, 0.80, 0.006), (0.806, 0.95, 0.002), (0.87, 1.0, 0.0), (0.93, 1.0, 0.002), (0.956, 0.95, 0.006), (0.968, 0.78, 0.012), (0.9715, 0.50, 0.018)]
    k.add("accent", g_loft([section(*s) for s in st]), angle=50)
    face = np.array([(0.8005, 0.797), (0.959, 0.812), (0.959, 0.884), (0.8005, 0.868)])
    pane = CK.g_prism(resample(face, 4) if False else face, 0, 0.0015)
    k.add("black", slab(face, 0.960, 0.9655, 0.002))
    inner = face.mean(0) + (face - face.mean(0)) * [0.95, 0.90]
    yy, zz = inner[:, 0], inner[:, 1]
    k.add("mirror", (np.stack([np.full(4, 0.9662), yy, zz], 1), [(0, 1, 2, 3)]), solid=False, name="MIRROR_")
    foot = skin([(0.70, 0.80, 0.95), (0.90, 0.80, 0.95)], (0, -0.35, -1), reach=0.5)
    for p, q in ((foot[0], (0.885, 0.835, 0.800)), (foot[1], (0.925, 0.850, 0.800))):
        q = np.array(q)
        m = 0.5 * (p + q) + [0, 0.035, 0.012]
        k.add("carbon", g_tube(CK.catmull([p - [0, 0, 0.01], m, q], 6), 0.0045, 10, squash=2.2, up=(0, 1, 0)), angle=60)
        k.add("carbon", g_cyl(0.013, 0.004, 14, 0.001), CK.frame(p, normals_at(p[None])[0]))

    # flush handle, position display on the quarter window, roof hatch fasteners [regs: four]
    fr = seat((1.725, 1.0, 0.596), (0, -1, 0), (1, 0, 0))
    k.add("void", g_prism(CK.rounded_rect(0.190, 0.030, 0.012), -0.002, 0.0006), fr)
    k.add("carbon", g_prism(CK.rounded_rect(0.150, 0.018, 0.008), 0.0, 0.005, 0.0015), fr)
    for x, y in ((1.725, -0.045), (1.725, -0.395), (2.095, -0.045), (2.095, -0.395)):
        fr = seat((x, y, 1.3), (0, 0, -1), (1, 0, 0))
        k.add("steel", g_rev([(0, 0.0125), (0.0012, 0.0120), (0.0014, 0.007), (0.0006, 0.0065), (0.0006, 0)], 18), CK.frame(fr[:3, 3], fr[:3, 2]), side=0)


# ---------------------------------------------------------------------------------------------------------------
# Rear
# ---------------------------------------------------------------------------------------------------------------
TAIL_D = np.array([-0.866, -0.50, 0.0])


def tail_uv(a, z):
    c = O._tail / np.linalg.norm(O._tail)
    base = np.array([3.62, 0.55, 0.0])
    a, z = np.broadcast_arrays(np.asarray(a, float), np.asarray(z, float))
    P = np.array(base + (a - base @ c)[..., None] * c)
    P[..., 2] = z
    return P


def rear(k, zones):
    # lamps: a smoked red lens over a dark tray with the light's signature: a long blade along the top that folds round the
    # outer end, a short one below
    V, T, _ = zones["taillamp"]
    fl, walls = recess(V, T, lambda P: P + TAIL_D * 0.030)
    k.add("tail_tray", fl, solid=False)
    k.add("tail_tray", walls, solid=False, angle=20)
    k.add("tail_lens", (V, [tuple(t) for t in T]), solid=False, angle=60)
    sk = lambda uv, depth: skin(tail_uv(uv[:, 0], uv[:, 1]), TAIL_D) + TAIL_D * depth
    P = O.TAILLAMP.P
    amin, amax = P[:, 0].min(), P[:, 0].max()
    top = lambda a: np.interp(a, *zip(*sorted({(-0.50 * x + 0.866 * y, z) for x, y, z in ((3.684, .300, .658), (3.664, .403, .677), (3.600, .600, .683), (3.530, .735, .684), (3.478, .768, .676))})))
    bot = lambda a: np.interp(a, *zip(*sorted({(-0.50 * x + 0.866 * y, z) for x, y, z in ((3.690, .312, .640), (3.690, .415, .603), (3.670, .550, .570), (3.588, .710, .570), (3.500, .757, .576), (3.462, .772, .600))})))
    a = np.linspace(amin + 0.030, amax - 0.022, 22)
    def blade(a, hi, lo, d0=0.008, d1=0.010, m="light_rear"):
        k.add(m, g_grid(np.stack([sk(np.stack([a, lo], 1), d1), sk(np.stack([a, hi], 1), d0)], 1)), solid=False, angle=60)
    blade(a, top(a) - 0.010, top(a) - 0.018)
    blade(a[5:], top(a[5:]) - 0.026, top(a[5:]) - 0.031)
    b = np.linspace(amax - 0.215, amax - 0.045, 10)
    blade(b, bot(b) + 0.030 + 0.02 * (b - b[0]), bot(b) + 0.010)
    zz = np.linspace(0.590, 0.665, 8)
    e = amax - 0.022
    k.add("light_rear", g_grid(np.stack([sk(np.stack([np.full(8, e - 0.012), zz], 1), 0.010), sk(np.stack([np.full(8, e), zz], 1), 0.008)], 1)[::-1]), solid=False)

    rings(k, 3.70, 0.700, (-1, 0, 0), 0.0575, 0.0395, "BADGE_RINGS_REAR")

    # under the bumper: a dark tray, the light bar, the crash structure with the rear towing eye and the jack point
    k.add("void", slab([(-0.582, 0.150), (0.582, 0.150), (0.582, 0.300), (-0.582, 0.300)], 3.600, 3.606, 0), side=0)
    k.add("carbon", slab([(-0.582, 0.268), (0.582, 0.268), (0.582, 0.300), (-0.582, 0.300)], 3.690, 3.735, 0.003), side=0)
    k.add("carbon", plate([(3.60, 0.216), (3.735, 0.222), (3.735, 0.228), (3.60, 0.224)], 0.565, 0.375, 0.001))
    k.add("carbon", slab(CK.rounded_rect(0.225, 0.034, 0.005) + [0, 0.264], 3.700, 3.768, 0.003), side=0)     # [regs: z 240-275, |y| < 105]
    for r in range(3):
        for i in range(24):
            y = (i - 11.5) * 0.0083
            k.add("light_rain", g_box((0.003, 0.0060, 0.0060)), xf((3.7690, y, 0.2555 + 0.0085 * r)), side=0)
    k.add("rain_lens", slab(CK.rounded_rect(0.212, 0.0275, 0.004) + [0, 0.264], 3.7700, 3.7722, 0), side=0)
    k.add("black", slab(CK.rounded_rect(0.135, 0.052, 0.008) + [0, 0.205], 3.58, 3.748, 0.004), side=0)
    k.add("steel", g_cyl(0.017, 0.05, 20, 0.003), xf((3.735, 0.040, 0.205), CK.rot("y", 90)))
    k.add("tow", g_tube([(3.768, 0.021 * math.sin(a), 0.196 + 0.026 * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 24, endpoint=False)], 0.0055, 8, closed=True), side=0, angle=60)
    k.add("steel", g_cyl(0.012, 0.05, 16, 0.002), xf((3.735, 0.255, 0.250), CK.rot("y", 90)))

    # corner panels behind the wheels: flat, each with an upright light unit (28 cells)
    panel = [(0.588, 0.196), (0.852, 0.206), (0.876, 0.330), (0.862, 0.392), (0.820, 0.425), (0.588, 0.425)]
    k.add("carbon", slab(panel, 3.742, 3.760, 0.003))
    k.add("black", slab(CK.rounded_rect(0.044, 0.128, 0.008) + [0.690, 0.330], 3.756, 3.7665, 0.002))
    for i in range(10):
        for j in (-1, 0, 1):
            k.add("light_rain", g_box((0.0028, 0.0078, 0.0085)), xf((3.7670, 0.690 + 0.0105 * j, 0.330 + (i - 4.5) * 0.0112)))
    k.add("rain_lens", slab(CK.rounded_rect(0.036, 0.118, 0.006) + [0.690, 0.330], 3.7680, 3.7700, 0))
    # the turned-under skin from the arch's lower edge to the panel
    xs = np.linspace(3.24, 3.742, 10)
    rows = []
    for x in xs:
        yo = float(F.rear_box_side(np.array([x]), np.array([0.2]))[0]) - 0.012
        zo = 0.032 + 0.16 * max(x - 3.20, 0)
        s = (x - xs[0]) / (xs[-1] - xs[0])
        yi, zi = yo - 0.012 - 0.082 * s, zo + 0.090 * s + 0.004
        rows.append([(x, yo - (yo - yi) * math.sin(q), zo + (zi - zo) * (1 - math.cos(q))) for q in np.linspace(0, math.pi / 2, 7)])
    G = np.array(rows)
    k.add("carbon", weld(g_join(g_grid(G), g_grid((G + [0, -0.001, 0.003])[::-1]))), angle=60, solid=False)
    # inner closing plate beside the diffuser
    k.add("carbon", plate([(3.12, 0.10), (3.40, 0.02), (3.742, 0.045), (3.742, 0.425), (3.42, 0.425)], 0.592, 0.004, 0.001))


# ---------------------------------------------------------------------------------------------------------------
# Wing
# ---------------------------------------------------------------------------------------------------------------
WING_PIVOT = (3.735, 1.045)
WING_DEG = 11.0                                             # [regs: set between -5 and +20 degrees; DRS drops it by up to 18]


def wing_section(chord=0.335, camber=0.095, p=0.42, thick=0.115, n=22):
    """An inverted single element, leading edge at 0: [(x, z)] clockwise from the trailing edge under and back over"""
    u = 0.5 * (1 - np.cos(np.linspace(0, np.pi, n)))
    yt = 5 * thick * (0.2969 * np.sqrt(u) - 0.1260 * u - 0.3516 * u ** 2 + 0.2843 * u ** 3 - 0.1015 * u ** 4) + 0.004 * u
    yc = np.where(u < p, camber / p ** 2 * (2 * p * u - u * u), camber / (1 - p) ** 2 * (1 - 2 * p + 2 * p * u - u * u))
    low = np.stack([u, -yc - yt], 1)
    up = np.stack([u, -yc + yt], 1)
    return chord * np.vstack([low[::-1], up[1:]])


def wing(k):
    a = math.radians(WING_DEG)
    S = wing_section()
    S = S - [0.055, -0.020]
    R = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
    S = S @ R.T + WING_PIVOT
    ys = np.array([-0.944, -0.6, -0.235, 0.0, 0.235, 0.6, 0.944])
    k.add("carbon", g_loft([[(x, y, z) for x, z in S] for y in ys]), side=0, angle=40)
    te = S[0]
    d = np.array([math.cos(a + 0.25), math.sin(a + 0.25)])
    g = np.array([-d[1], d[0]])
    lip = [te + g * 0.0 - d * 0.0025, te + g * 0.0 + d * 0.0005, te + g * 0.013 + d * 0.0005, te + g * 0.013 - d * 0.0025]
    k.add("carbon", g_loft([[(x, y, z) for x, z in lip] for y in (-0.944, 0.944)]), side=0)
    # end plates: x 3657 to 4033 [Audi: 4,958 mm overall], z 951 to 1147
    ep = np.array([(3.672, 0.951), (4.012, 0.951), (4.033, 0.972), (4.033, 1.138), (4.024, 1.147), (3.682, 1.147), (3.657, 1.120), (3.657, 0.968)])
    k.add("accent", plate(ep, 0.950, 0.006, 0.002), name=None)
    for z in (0.985, 1.115):
        k.add("steel", g_cyl(0.006, 0.0035, 10, 0.001), xf((3.79, 0.950, z), CK.rot("x", -90)))
    # swan necks at y = 230: off the boot, up ahead of the wing and over its nose to the pivot on its upper side
    out = CK.catmull([(3.375, 0.775), (3.462, 0.870), (3.545, 0.975), (3.588, 1.055), (3.632, 1.118), (3.700, 1.143), (3.775, 1.130), (3.822, 1.092)], 5)
    inn = CK.catmull([(3.812, 1.060), (3.765, 1.084), (3.708, 1.098), (3.668, 1.070), (3.646, 1.010), (3.632, 0.930), (3.628, 0.850), (3.640, 0.775)], 5)
    k.add("carbon", plate(np.vstack([out, inn])[::-1], 0.234, 0.0085, 0.002), angle=30)
    for y in (0.214, 0.2505):
        k.add("alu", g_box((0.075, 0.006, 0.030), 0.0025), xf((3.792, y, 1.066), CK.rot("y", -WING_DEG)))
    k.add("steel", g_cyl(0.0065, 0.048, 12, 0.001), xf((3.800, 0.2065, 1.083), CK.rot("x", -90)))
    # the DRS pistons ahead of the wing's nose
    k.add("alu", g_tube([(3.660, 0.2425, 1.088), (3.752, 0.2425, 1.118)], 0.0085, 12), angle=60)
    k.add("steel", g_tube([(3.750, 0.2425, 1.117), (3.800, 0.2425, 1.092)], 0.0040, 10), angle=60)
    for p in ((3.40, 0.245), (3.50, 0.245), (3.60, 0.245)):
        fr = seat((p[0], p[1], 1.0), (0, 0, -1))
        k.add("steel", CK.g_bolt(0.0045, 0.004), fr)
    q = skin([(3.38, 0.230, 1.0), (3.64, 0.230, 1.0)], (0, 0, -1))
    k.add("carbon", bead(resample(q + [0, 0, 0.1], 10), (0, 0, -1), 0.045, 0.004), angle=40)


# ---------------------------------------------------------------------------------------------------------------
# Roof and screen
# ---------------------------------------------------------------------------------------------------------------
def roof(k):
    up = lambda x, y=0.0: skin([(x, y, 1.4)], (0, 0, -1), reach=0.6)[0]
    # telemetry blade on its base, whip and GPS fin further back
    p = up(1.433)
    k.add("black", g_prism(CK.rounded_rect(0.090, 0.045, 0.018), -0.004, 0.006, 0.002), xf(p), side=0)
    k.add("black", plate([(1.405, p[2] + 0.004), (1.462, p[2] + 0.004), (1.486, p[2] + 0.085), (1.474, p[2] + 0.090), (1.452, p[2] + 0.084)], 0.0025, 0.005, 0.0012), side=0)
    p = up(2.252, -0.046)
    k.add("black", g_rev([(-0.003, 0.018), (0.004, 0.017), (0.012, 0.008), (0.026, 0.0045), (0.030, 0.0018), (0.300, 0.0011), (0.302, 0)], 12), CK.frame(p, (0.22, 0, 1)), side=0)
    p = up(2.377)
    fin = [(2.330, p[2] + 0.012), (2.425, p[2] - 0.016), (2.432, p[2] + 0.030), (2.418, p[2] + 0.038), (2.385, p[2] + 0.030)]
    k.add("black", plate(fin, 0.006, 0.012, 0.004), side=0)
    # wiper: parked upright on the centre line
    xs = np.linspace(0.395, 0.835, 12)
    s = skin(np.stack([xs, 0 * xs, np.full(12, 1.4)], 1), (0, 0, -1), reach=0.9)
    n = normals_at(s)
    k.add("black", g_cyl(0.017, 0.024, 18, 0.003), CK.frame(s[0] - n[0] * 0.004, n[0]), side=0)
    k.add("black", g_tube(s[:8] + n[:8] * np.linspace(0.022, 0.017, 8)[:, None], np.linspace(0.0075, 0.0045, 8), 10, squash=1.5), side=0, angle=60)
    b = np.linspace(0.50, 0.86, 14)
    s = skin(np.stack([b, 0 * b + 0.004, np.full(14, 1.4)], 1), (0, 0, -1), reach=0.9)
    n = normals_at(s)
    k.add("rubber", CK.g_ribbon(s + n * 0.005, n, 0.004, 0.010), side=0)
    k.add("black", CK.g_ribbon(s + n * 0.0115, n, 0.009, 0.004), side=0)


# ---------------------------------------------------------------------------------------------------------------
# Suspension: double wishbones and pushrods on the regulations' pivots [regs: tables 47 and 48, the middle of each box]
# ---------------------------------------------------------------------------------------------------------------
def suspension(k):
    arm = lambda a, b, r=0.0115, sq=1.9, m="arm": k.add(m, g_tube([a, b], r, 12, squash=sq, up=(0, 0, 1)), angle=60)
    ball = lambda p, r=0.017: k.add("steel", g_rev([(-r, 0)] + [(r * math.sin(t), r * math.cos(t)) for t in np.linspace(-1.2, 1.2, 7)] + [(r, 0)], 14), xf(p), angle=60)
    fz, rz = 0.3000, 0.2700
    up_f, lo_f = (0.020, 0.655, fz + 0.115), (-0.010, 0.690, fz - 0.135)
    for a in ((-0.110, 0.393, 0.330), (0.430, 0.371, 0.280)):
        arm(a, up_f); ball(a)
    for a in ((-0.122, 0.215, 0.080), (0.430, 0.336, 0.160)):
        arm(a, lo_f, 0.0125); ball(a)
    arm((-0.176, 0.360, 0.330), (-0.135, 0.660, fz + 0.035), 0.0095, 1.2)            # track rod, rack axis at x -176, z 330 [regs]
    arm((0.040, 0.655, fz - 0.095), (0.115, 0.330, 0.470), 0.0105, 1.0, "steel")     # pushrod
    ball(up_f, 0.020); ball(lo_f, 0.021)
    up_r, lo_r = (2.765, 0.630, rz + 0.120), (2.740, 0.655, rz - 0.130)
    for a in ((2.473, 0.215, 0.355), (2.972, 0.194, 0.365)):
        arm(a, up_r); ball(a)
    for a in ((2.471, 0.215, 0.220), (2.990, 0.171, 0.180)):
        arm(a, lo_r, 0.0125); ball(a)
    arm((2.990, 0.171, 0.255), (2.895, 0.640, rz - 0.010), 0.0100, 1.2)
    arm((2.725, 0.610, rz - 0.095), (2.670, 0.200, 0.440), 0.0105, 1.0, "steel")
    ball(up_r, 0.020); ball(lo_r, 0.021)
    # drive shaft, uprights and cooling scoops
    k.add("steel", g_tube([(2.750, 0.150, 0.270), (2.750, 0.640, rz)], 0.0165, 16), angle=60)
    k.add("boot", g_rev([(0, 0.040), (0.02, 0.046), (0.03, 0.036), (0.045, 0.040), (0.055, 0.030), (0.070, 0.033), (0.085, 0.022)], 20), CK.frame((2.750, 0.150, 0.270), (0, 1, 0)), angle=60)
    k.add("boot", g_rev([(0, 0.040), (0.02, 0.046), (0.03, 0.036), (0.045, 0.040), (0.055, 0.030), (0.070, 0.033), (0.085, 0.022)], 20), CK.frame((2.750, 0.640, rz), (0, -1, 0)), angle=60)
    for x, z, up, lo in ((0.0, fz, up_f, lo_f), (2.750, rz, up_r, lo_r)):
        y = 0.672
        out = [(x - 0.075, z - 0.085), (x - 0.03, z - 0.155), (x + 0.03, z - 0.155), (x + 0.075, z - 0.085), (x + 0.085, z + 0.02), (x + 0.040, z + 0.140), (x - 0.02, z + 0.140), (x - 0.085, z + 0.02)]
        k.add("alu", plate(out, y + 0.018, 0.036, 0.006))
        duct = [[(x - 0.14 + 0.03 * i, y - 0.045 + 0.055 * math.cos(q) - 0.010 * i, z + 0.03 + 0.075 * math.sin(q) * (1 - 0.06 * i)) for q in np.linspace(0, 2 * np.pi, 16, endpoint=False)] for i in range(5)]
        k.add("carbon", g_loft(duct, caps=False), angle=60, solid=False)


def build(k, right):
    floor(k)
    front(k, right)
    sides(k, right)
    rear(k, right)
    wing(k)
    roof(k)
    suspension(k)
