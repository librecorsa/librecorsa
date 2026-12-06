"""LC-GT3 v2 shell: a loft whose sections come from longitudinal lines (knots along y) fitted to concept 03
through cameras matched on its wheels. Runs inside Blender; `build_shell_v2(lines)` returns the shell object."""
import bpy, bmesh, math, json, os
import numpy as np

def pchip(knots, ys):
    """Monotone cubic (Fritsch-Carlson) through knots [(y, v)], evaluated at ys; held flat outside"""
    k = np.array(sorted(knots), dtype=float)
    x, y = k[:, 0], k[:, 1]
    if len(x) == 1:
        return np.full_like(ys, y[0], dtype=float)
    h = np.diff(x); d = np.diff(y) / h
    m = np.zeros_like(y)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    out = np.empty_like(ys, dtype=float)
    for j, t in enumerate(ys):
        if t <= x[0]: out[j] = y[0]; continue
        if t >= x[-1]: out[j] = y[-1]; continue
        i = min(np.searchsorted(x, t) - 1, len(x) - 2)
        s = (t - x[i]) / h[i]
        h00, h10, h01, h11 = 2*s**3 - 3*s**2 + 1, s**3 - 2*s**2 + s, -2*s**3 + 3*s**2, s**3 - s**2
        out[j] = h00 * y[i] + h10 * h[i] * m[i] + h01 * y[i + 1] + h11 * h[i] * m[i + 1]
    return out

HOOD = {}
KEYS = ["zb", "W", "zW", "xs", "zs", "xp", "zp", "xv", "zv", "xc", "zc", "zt", "kD", "kE", "kF", "kG", "kH"]

def station_table(lines, n):
    y0, y1 = lines["nose_y"], lines["tail_y"]
    # denser towards both ends, where the plan closes
    u = np.linspace(0, 1, n)
    ys = y0 + (y1 - y0) * (u - 0.035 * np.sin(2 * np.pi * u))
    cols = {k: pchip(lines[k], ys) for k in KEYS}
    cols["_y"] = ys
    HOOD.clear(); HOOD.update(lines.get("hood", {}))
    return ys, cols

def rounded_polyline(pts, sizes, straight_n, corner_n):
    P = [np.array(p, dtype=float) for p in pts]
    n = len(P)
    seg = [np.linalg.norm(P[i + 1] - P[i]) for i in range(n - 1)]
    ends = []
    for i in range(1, n - 1):
        d1 = (P[i] - P[i - 1]) / max(seg[i - 1], 1e-9)
        d2 = (P[i + 1] - P[i]) / max(seg[i], 1e-9)
        t = min(sizes[i - 1], 0.49 * seg[i - 1], 0.49 * seg[i])
        ends.append((P[i] - d1 * t, P[i] + d2 * t))
    out = []
    starts = [P[0]] + [e[1] for e in ends]
    stops = [e[0] for e in ends] + [P[-1]]
    for i in range(n - 1):
        a, b = starts[i], stops[i]
        for k in range(straight_n[i]):
            out.append(a + (b - a) * k / straight_n[i])
        if i < n - 2:
            c0, c2 = ends[i]; c1 = P[i + 1]
            for k in range(corner_n[i]):
                u = k / corner_n[i]
                out.append((1 - u) ** 2 * c0 + 2 * (1 - u) * u * c1 + u * u * c2)
    out.append(P[-1])
    return np.array(out)

# Ring points per panel and per corner of a half-section in the mesh, and how many times denser the sections are
# generated for the fairing pass (the mesh keeps every OVERth point)
STRAIGHT = [3, 1, 2, 4, 3, 4, 4, 3]
CORNER = [2, 3, 7, 8, 7, 7, 8]
OVER = 4
FAIR = dict(sy=0.06, ss=0.022, top=0.035, z0=0.62, z1=0.74, iters=2)

def ramp(t):
    """0 to 1 over t in [0, 1], with no kink at either end"""
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)

def half_section(c, i):
    g = {k: float(c[k][i]) for k in KEYS}
    g["y"] = float(c["_y"][i])
    # keep every section a valid car section: inside the GT3 width, each line inboard of / above the one below it
    g["W"] = min(g["W"], 1.024)
    g["zb"] = max(g["zb"], 0.085)
    g["xs"] = min(g["xs"], g["W"] - 0.004)
    g["xp"] = min(g["xp"], g["xs"] - 0.02)
    g["xv"] = min(g["xv"], g["xp"] - 0.03)
    g["xc"] = min(g["xc"], g["xv"] - 0.05)
    g["zs"] = max(g["zs"], g["zW"] + 0.05)
    g["zp"] = max(g["zp"], g["zs"] + 0.02)
    g["zv"] = max(g["zv"], g["zp"])
    g["zc"] = max(g["zc"], g["zv"] + 0.01)
    g["zt"] = max(g["zt"], g["zc"])
    hv = HOOD.get("valley", 0.0)
    if hv and g["y"] < HOOD["y1"]:
        f = ramp((HOOD["y1"] - g["y"]) / HOOD["ramp"]) * ramp((g["y"] - HOOD["y0"]) / HOOD["ramp"])
        # the bonnet sits below the fender peaks; a centre bulge rises again between the vents. The bonnet's form
        # takes over from the cabin's over `blend` metres ahead of y1, so there is no step across the cowl
        # and from the nose's own lines over `nose` metres behind y0, so the nose's top has no ridge down its middle
        hb = ramp((HOOD["y1"] - g["y"]) / HOOD.get("blend", 0.3)) * ramp((g["y"] - HOOD["y0"]) / HOOD.get("nose", 0.2))
        base = g["zp"] - hv * f
        zv = min(g["zv"], base); xv = min(g["xv"], HOOD["xv"] * f + g["xv"] * (1 - f))
        zc = max(base + HOOD["bulge"] * f, zv + 0.01)
        zt = max(zc + 0.004, g["zt"] - hv * f * 0.6)
        for k, v in (("zv", zv), ("xv", xv), ("zc", zc), ("zt", zt)):
            g[k] += (v - g[k]) * hb
    W = g["W"]
    pts = [(0.0, g["zb"]), (W - 0.10, g["zb"]), (W - 0.035, g["zb"] + 0.10), (W, g["zW"]), (g["xs"], g["zs"]),
           (g["xp"], g["zp"]), (g["xv"], g["zv"]), (g["xc"], g["zc"]), (0.0, g["zt"])]
    sizes = [0.03, 0.05, g["kD"], g["kE"], g["kF"], g["kG"], g["kH"]]
    return rounded_polyline(pts, sizes, [k * OVER for k in STRAIGHT], [k * OVER for k in CORNER])

def gauss_rows(t, sigma):
    """Row-normalised Gaussian weights between samples at t (n,), each row with its own sigma (n,); a row whose sigma
    is ~0 is the identity. Weighted by the samples' spacing, so uneven sampling does not pull the curve"""
    t = np.asarray(t, float); n = len(t)
    w = np.gradient(t) if n > 1 else np.ones(1)
    sg = np.maximum(np.asarray(sigma, float), 1e-6)[:, None]
    K = np.exp(-0.5 * ((t[None, :] - t[:, None]) / sg) ** 2) * np.abs(w)[None, :]
    K[np.asarray(sigma) < 1e-5] = 0.0
    K[np.arange(n), np.arange(n)] += 1e-12
    return K / K.sum(1, keepdims=True)

def fair_grid(G, ys, p):
    """Fair the loft before it is meshed. G is (stations, ring points of the half-section, [x, z]), each ring index
    being the same feature of the section at every station.
      - along the car: every ring index's curve x(y), z(y) is smoothed over `sy` metres. That takes out the kinks the
        section's limits and the lines' knots leave, which is what makes reflections wobble; the outline moves by
        sy^2 / 2R, under 2 mm where it curves at R > 1 m.
      - round the section: a window of `ss` metres of arc on the sides and `top` metres on the upper surfaces (above
        z0..z1, where the long reflections lie), so panels run into their corners with no jump in curvature. The half
        is mirrored across the centre line first, so the section stays symmetric and level there."""
    G = G.copy(); n, h, _ = G.shape
    # along the car the grid is carried past the nose and the tail by point reflection: the end sections stay put
    # and the window keeps its full width right up to them
    k = max(1, int(np.searchsorted(ys - ys[0], 3.5 * p["sy"])) + 1)
    ye = np.r_[2 * ys[0] - ys[1:k + 1][::-1], ys, 2 * ys[-1] - ys[-k - 1:-1][::-1]]
    Ky = gauss_rows(ye, np.full(len(ye), p["sy"]))[k:k + n] if p["sy"] > 0 else None
    for _ in range(int(p.get("iters", 1))):
        if Ky is not None:
            E = np.concatenate([2 * G[:1] - G[1:k + 1][::-1], G, 2 * G[-1:] - G[-k - 1:-1][::-1]], 0)
            G = np.einsum("ik,kjd->ijd", Ky, E)
        if p["ss"] > 0 or p["top"] > 0:
            pad = h - 1
            for i in range(n):
                S = G[i]
                # bottom centre ... top centre, extended by its mirror image past both ends
                lo = S[1:pad + 1][::-1] * [-1, 1]; hi = S[-pad - 1:-1][::-1] * [-1, 1]
                E = np.vstack([lo, S, hi])
                s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(E, axis=0), axis=1))]
                up = np.clip((E[:, 1] - p["z0"]) / (p["z1"] - p["z0"]), 0, 1); up = up * up * (3 - 2 * up)
                Ks = gauss_rows(s, p["ss"] + (p["top"] - p["ss"]) * up)[pad:pad + h]
                G[i] = Ks @ E
    G[:, 0, 0] = 0.0; G[:, -1, 0] = 0.0
    return G

def build_shell_v2(lines, n_stations=None, name="shell"):
    ys, c = station_table(lines, n_stations or lines.get("stations", 200))
    # the half-sections, densely; the sculpt passes; the fairing; then every OVERth point is a mesh vertex
    G = np.array([half_section(c, i) for i in range(len(ys))])
    n, h, _ = G.shape
    if lines.get("sculpt") is not None:
        import importlib, lc_gt3_sculpt as SC; importlib.reload(SC)
        V = np.stack([G[..., 0], np.repeat(ys[:, None], h, 1), G[..., 1]], -1).reshape(-1, 3)
        V = SC.sculpt(V, lines["sculpt"] or SC.DEFAULT_OPS).reshape(n, h, 3)
        G = V[..., [0, 2]]
    fair = dict(FAIR, **lines.get("fair", {}))
    if fair.get("on", True):
        G = fair_grid(G, ys, fair)
    G = G[:, ::OVER]
    rings = []
    for i, y in enumerate(ys):
        sec = G[i]
        left = [(x, y, z) for x, z in sec]
        right = [(-x, y, z) for x, z in sec[::-1][1:-1]]
        rings.append(left + right)
    m = len(rings[0])
    verts = [v for r in rings for v in r]
    faces = []
    for i in range(len(rings) - 1):
        for j in range(m):
            j2 = (j + 1) % m
            faces.append((i * m + j, i * m + j2, (i + 1) * m + j2, (i + 1) * m + j))
    for idx, flip in ((0, True), (len(rings) - 1, False)):
        cen = np.mean(np.array(rings[idx]), axis=0)
        bulge = lines.get("cap_bulge", 0.03) * (-1 if idx == 0 else 1)
        base = idx * m
        r = lines.get("nose_round", 0.0) if idx == 0 else 0.0
        if r > 0:
            # round the nose's edge into its face: rings stepping in towards the centre and forward on a quarter circle
            ring0 = np.array(rings[idx]); d = cen - ring0; d[:, 1] = 0.0
            d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-9)
            steps = 6
            for k in range(1, steps + 1):
                a = 0.5 * math.pi * k / steps
                ring = ring0 + d * r * (1 - math.cos(a)); ring[:, 1] = ring0[:, 1] - r * math.sin(a)
                verts += [tuple(v) for v in ring]
                b = len(verts) - m
                for j in range(m):
                    j2 = (j + 1) % m
                    f = (base + j, base + j2, b + j2, b + j)
                    faces.append(f[::-1] if flip else f)
                base = b
            bulge = -max(abs(bulge) - r, 0.0)
            cen = cen.copy(); cen[1] -= r
        verts.append((cen[0], cen[1] + bulge, cen[2]))
        ci = len(verts) - 1
        for j in range(m):
            j2 = (j + 1) % m
            f = (ci, base + j, base + j2)
            faces.append(f[::-1] if flip else f)
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    return o, ys, c
