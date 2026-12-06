"""LC-GT3 v2: the body fitted to concept 03 through cameras matched on its wheels. Runs inside Blender with the v1
script loaded as `v1` (helpers, palette, parts, rig and export) and the shell / knife modules."""
import bpy, json, math, os
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
def J(name): return json.load(open(os.path.join(HERE, name)))

def resample(loop, n):
    P = np.array(loop, float); P = np.vstack([P, P[:1]])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, s[-1], n, endpoint=False)
    return np.c_[np.interp(t, s, P[:, 0]), np.interp(t, s, P[:, 1])]

def ring_centre_px(ring, n=160):
    """The LED ring's centre line in pixels: outer and inner edges resampled from matching start angles, averaged"""
    o, i = np.array(ring["outer"], float), np.array(ring["inner"], float)
    c = o.mean(0)
    def by_angle(P):
        a = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]); k = np.argmin(np.abs(a - np.pi)); P = np.roll(P, -k, 0)
        area = 0.5 * np.sum(P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1])
        if area < 0: P = P[::-1]
        a = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]); P = np.roll(P, -int(np.argmin(np.abs(a - np.pi))), 0)
        return resample(P, n)
    return 0.5 * (by_angle(o) + by_angle(i))

def ray_hits(cam, px, bvh, K):
    eye = cam.matrix_world.translation.copy(); out = []
    for u, v in px:
        h = bvh.ray_cast(eye, K.ray_dir(cam, u, v), 30.0)
        out.append(np.array(h[0]) if h[0] is not None else None)
    return out

def symmetric_outline(P3, n=120):
    """A closed outline in the (x, z) plane, symmetric about x = 0, from 3D points seen from one side: polar radius
    about the centre, averaged with its mirror image"""
    Q = np.array([p for p in P3 if p is not None])
    xz = Q[:, [0, 2]]; c = np.array([0.0, xz[:, 1].mean()])
    ang = np.arctan2(xz[:, 1] - c[1], xz[:, 0] - c[0]); r = np.linalg.norm(xz - c, axis=1)
    A = np.r_[ang, np.pi - ang]; R = np.r_[r, r]; A = (A + np.pi) % (2 * np.pi) - np.pi
    o = np.argsort(A); A, R = A[o], R[o]
    t = np.linspace(-np.pi, np.pi, n, endpoint=False)
    Rw = np.interp(t, np.r_[A - 2*np.pi, A, A + 2*np.pi], np.r_[R, R, R])
    k = np.exp(-0.5 * (np.arange(-3, 4) / 1.2) ** 2); k /= k.sum()
    Rw = np.convolve(np.r_[Rw[-3:], Rw, Rw[:3]], k, "same")[3:-3]
    ys = Q[:, 1]
    return np.c_[c[0] + Rw * np.cos(t), c[1] + Rw * np.sin(t)], float(np.median(ys)), float(ys.min()), float(ys.max())

def lozenge(v1, K, shell, pal, parts, cam, ring, end, depth=0.075, light="light_front", name="front"):
    bvh = BVHTree.FromObject(shell, bpy.context.evaluated_depsgraph_get())
    hits = ray_hits(cam, ring_centre_px(ring), bvh, K)
    outline, ymed, ymin, ymax = symmetric_outline(hits)
    probe = v1.Probe(shell)
    ring3 = []
    for u, v in outline:
        loc, _n = probe.surface("y", u, v, from_hi=(end > 0))
        ring3.append((u, (loc[1] if loc is not None else ymed) + (0.001 if end > 0 else -0.001), v))
    ring3 = np.array(ring3)
    if end < 0:   # nose: the recess goes in towards +y
        back = ring3[:, 1].max() + depth
        shell = v1.recess(shell, outline, "y", ring3[:, 1].min() - 0.4, back, pal["black"])
        panel_y = back - 0.006
    else:
        back = ring3[:, 1].min() - depth
        shell = v1.recess(shell, outline, "y", back, ring3[:, 1].max() + 0.4, pal["black"])
        panel_y = back + 0.006
    parts.append(v1.polyline_tube([tuple(p) for p in ring3], 0.0085, pal[light], f"{name}_led_ring"))
    grille = v1.textured_mat("grille_mesh_insert", v1.mesh_texture())
    parts.append(v1.flat_panel(v1.offset_poly(outline, -0.002), "y", panel_y, grille, f"grille_{name}", uv_scale=0.06))
    return shell, outline, ring3


def vents_from_image(v1, K, shell, pal, parts, cam, loops, depth=0.035):
    """Each vent outline on the concept (seen on the car's +x side) is cast onto the shell, its top-view outline made
    symmetric, recessed into the bonnet or wing top, and filled with louvres; the -x side's is its mirror image"""
    bvh = BVHTree.FromObject(shell, bpy.context.evaluated_depsgraph_get())
    probe = v1.Probe(shell)
    for loop in loops:
        px = resample(loop, 48)
        hits = [h for h in ray_hits(cam, px, bvh, K) if h is not None]
        if len(hits) < 10:
            continue
        xy = np.array([(h[0], h[1]) for h in hits])
        xy = v1.rounded_poly([tuple(p) for p in xy[::3]], 0.02)
        for side in (1, -1):
            pp = np.array([(side * abs(x), y) for x, y in xy])
            if side < 0:
                pp = pp[::-1]
            zs = [probe.surface("z", u, v)[0] for u, v in pp]
            zs = [z[2] for z in zs if z is not None]
            if not zs:
                continue
            zmin = min(zs)
            shell = v1.recess(shell, pp, "z", zmin - depth, 2.0, pal["grille"])
            n = max(4, int(np.ptp(pp[:, 1]) / 0.035))
            parts += v1.louvres(pp, "z", zmin - 0.004, 0.02, n, pal["black"], along="v", tilt=-30)
            probe = v1.Probe(shell)
    return shell


# ---------------------------------------------------------------------------------------------------------------
# Aero and small parts, placed to concept 03 (positions checked by overlay through the matched cameras)
# ---------------------------------------------------------------------------------------------------------------
P = dict(
    mirror=dict(x=0.97, y=-0.10, z=0.90),
    # the blade: from y0 to y1, its underside at z0, `blade` thick, out to x_out with a small upturned edge `edge` high;
    # the sill riser stands `stand` proud of the body's side (probed) up to z_top, where it is chamfered back into the
    # body; the rear end's outer corner is cut back by `tail_cut` over `tail_len`
    skirt=dict(y0=-0.95, y1=0.95, x_in=0.80, x_out=0.995, z0=0.058, blade=0.012, edge=0.007, stand=0.006, z_top=0.15,
               tail_cut=0.035, tail_len=0.12, stations=17),
    exhaust=dict(x_tip=0.995, ys=(0.74, 0.82), z=0.265),   # side exits ahead of the rear wheels (Art. 314)
    filler=dict(y=1.24, z=0.86),                          # right rear quarter, 0.42 m behind the exits (Art. 401)
)

def build_skirt(v1, pal, parts, probe, sk):
    """Concept 03's side skirt: a slim carbon blade standing out from the sill with a small upturned outer edge, under
    a carbon riser that stands just proud of the body's side (probed) and is chamfered back into it"""
    import bmesh
    ys = np.linspace(sk["y0"], sk["y1"], sk["stations"])
    z0, t, e, zt = sk["z0"], sk["blade"], sk["edge"], sk["z_top"]
    def side_at(z):   # the body's side at this height, at each station (eased along the car)
        x = np.array([loc[0] if loc is not None and loc[0] > sk["x_in"] else np.nan
                      for loc, _n in (probe.surface("x", float(y), float(z)) for y in ys)])
        if not np.isfinite(x).any():
            return np.full(len(ys), sk["x_out"] - 0.07)
        x = np.interp(ys, ys[np.isfinite(x)], x[np.isfinite(x)])
        return np.convolve(np.r_[x[:1], x, x[-1:]], [0.25, 0.5, 0.25], "valid")
    x_lo, x_hi = side_at(z0 + t + 0.034), side_at(zt - 0.008)
    x_lo = np.maximum(x_lo, x_hi - 0.02)
    rows = []
    for y, xa, xb in zip(ys, x_lo, x_hi):
        xo = sk["x_out"] - sk["tail_cut"] * max(0.0, 1.0 - (sk["y1"] - y) / sk["tail_len"])
        xr = min(max(xa + sk["stand"], sk["x_in"] + 0.03), xo - 0.045)   # the riser's foot and, under the chamfer, its top
        xt = min(max(xb + sk["stand"], sk["x_in"] + 0.03), xo - 0.02)
        rows.append([(sk["x_in"], z0), (xo - 0.005, z0), (xo, z0 + 0.004), (xo, z0 + t + e - 0.002), (xo - 0.002, z0 + t + e),
                     (xo - 0.006, z0 + t + e), (xo - 0.012, z0 + t), (xr + 0.03, z0 + t), (xr + 0.012, z0 + t + 0.005),
                     (xr + 0.002, z0 + t + 0.018), (xr, z0 + t + 0.034), (xt, zt - 0.008), (xt - 0.003, zt - 0.002),
                     (xt - 0.016, zt + 0.004), (sk["x_in"], zt + 0.004)])
    m = len(rows[0])
    for side in (1, -1):
        verts = [(side * x, float(y), z) for y, row in zip(ys, rows) for x, z in row]
        faces = [(j * m + i, j * m + (i + 1) % m, (j + 1) * m + (i + 1) % m, (j + 1) * m + i) for j in range(len(ys) - 1) for i in range(m)]
        faces += [tuple(range(m)), tuple((len(ys) - 1) * m + i for i in range(m))]
        o = v1.mesh_from("skirt", verts, faces, pal["carbon"])
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data); bm.free()
        parts.append(o)
    print("skirt", json.dumps(dict(body_x=[round(float(min(x_lo.min(), x_hi.min())), 3), round(float(max(x_lo.max(), x_hi.max())), 3)], blade_z=[z0, z0 + t],
                                   riser_top=zt, x_out=sk["x_out"])))


def exhaust_recess(v1, shell, pal, p=P, depth=0.05):
    """A dark rounded pocket in each side round the two exhaust tips, so the tips sit in it instead of half buried in
    the body"""
    e = p["exhaust"]
    y0, y1 = min(e["ys"]) - 0.048, max(e["ys"]) + 0.048
    yz = v1.rounded_poly([(y0, e["z"] - 0.045), (y1, e["z"] - 0.045), (y1, e["z"] + 0.045), (y0, e["z"] + 0.045)], 0.04)
    probe = v1.Probe(shell)
    xs = [h[0] for h in (probe.surface("x", float(u), float(v))[0] for u, v in yz) if h is not None]
    if not xs:
        return shell
    xin = min(xs) - depth
    shell = v1.recess(shell, yz, "x", xin, 2.0, pal["black"])
    shell = v1.recess(shell, yz, "x", -2.0, -xin, pal["black"])
    return shell


def build_parts(v1, pal, parts, probe, probe_nose=None, p=P):
    build_skirt(v1, pal, parts, probe_nose or probe, p["skirt"])
    import lc_gt3_rear_aero as RA
    RA.build_rear_aero(v1, pal, parts, probe)
    m = p["mirror"]
    v1_mirrors = []
    v1.build_mirrors(pal, v1_mirrors)
    for o in v1_mirrors:
        o.location.x += math.copysign(m["x"] - 0.955, o.location.x)
        o.location.y += m["y"] - (-0.43)
        o.location.z += m["z"] - 0.945
    parts += v1_mirrors
    e = p["exhaust"]
    for side in (1, -1):
        for y in e["ys"]:
            # a short tip set into the body's exhaust recess (exhaust_recess), dark inside so it reads as a pipe
            # the body's side there before the exhaust pocket was cut, the tip standing 5 mm proud of it
            loc, _n = (probe_nose or probe).surface("x", y, e["z"])
            x_tip = (float(loc[0]) if loc is not None else e["x_tip"]) + 0.005
            pipe = v1.revolve("exhaust", [(0.0, 0.0), (0.0, 0.031), (0.07, 0.031), (0.074, 0.034), (0.078, 0.031), (0.078, 0.027), (0.0, 0.027)],
                              24, pal["metal"])
            pipe.location = (side * (x_tip - 0.078), y, e["z"])
            pipe.rotation_euler = (0, 0, 0 if side > 0 else math.pi)
            parts.append(pipe)
            soot = v1.revolve("exhaust_inner", [(0.0, 0.0), (0.0, 0.027), (0.004, 0.027), (0.004, 0.0)], 24, pal["black"])
            soot.location = (side * (x_tip - 0.06), y, e["z"])
            soot.rotation_euler = pipe.rotation_euler
            parts.append(soot)
    f = p["filler"]
    loc, nor = probe.surface("x", f["y"], f["z"], from_hi=False)
    if loc is not None:
        cap = v1.revolve("fuel_filler", [(0.0, 0.0), (0.0, 0.04), (0.006, 0.04), (0.008, 0.0)], 24, pal["black"])
        cap.location = Vector(loc) + Vector(nor) * 0.001
        cap.rotation_euler = Vector((1, 0, 0)).rotation_difference(Vector(nor)).to_euler()
        parts.append(cap)


ZONES = dict(rear_lower=dict(y_min=1.70, z_max=0.372))


# ---------------------------------------------------------------------------------------------------------------
# Concept 03's teal, as regions drawn on the body (see lc_gt3_regions): traced over the concept's teal cast through the
# matched cameras onto the body and laid out flat from the side, above, the front and behind. Drawn for the left side
# (+x); the right side is the mirror image. Each: (anchors, seeds)
# ---------------------------------------------------------------------------------------------------------------
TEAL_REGIONS = dict(
    # the stripe along each edge of the bonnet: from above the headlight up the inside of the front wing's crest,
    # widest over the wheel, narrowing to the windscreen's base corner where the shoulder line takes over
    bonnet=([("z", 0.61, -1.95, "c"), ("z", 0.69, -1.75), ("z", 0.76, -1.55), ("z", 0.80, -1.35), ("z", 0.80, -1.15),
             ("z", 0.78, -0.93, "c"), ("z", 0.72, -0.95, "c"), ("z", 0.70, -1.15), ("z", 0.66, -1.35), ("z", 0.61, -1.55),
             ("z", 0.57, -1.75), ("z", 0.52, -1.93, "c")],
            [("z", 0.70, -1.45), ("z", 0.76, -1.10)], "side"),
    # the shoulder line from behind the front wheel, under the side glass, up round the quarter glass, over the haunch
    # to the tail
    shoulder=([("x", -1.05, 0.784, "c"), ("x", -0.9, 0.768), ("x", -0.6, 0.760), ("x", -0.2, 0.766), ("x", 0.4, 0.789),
               ("x", 0.9, 0.812), ("x", 1.15, 0.814), ("x", 1.4, 0.810), ("x", 1.65, 0.80), ("x", 1.85, 0.785),
               ("x", 1.97, 0.765, "c"), ("x", 1.97, 0.845, "c"), ("x", 1.8, 0.862), ("x", 1.55, 0.885), ("x", 1.36, 0.905),
               ("x", 1.26, 0.96), ("x", 1.16, 1.005, "c"), ("x", 1.10, 0.97), ("x", 1.08, 0.893, "c"), ("x", 0.95, 0.880),
               ("x", 0.5, 0.855), ("x", 0.0, 0.835), ("x", -0.4, 0.815), ("x", -0.8, 0.800)],
              [("x", -0.5, 0.795), ("x", 0.0, 0.81), ("x", 1.5, 0.85)], "side"),
    # the L low on the doors: along the sill and up the front of the rear wheel arch, its leading edge raked
    door_l=([("x", -0.50, 0.10, "c"), ("x", 0.935, 0.10, "c"), ("x", 0.935, 0.52), ("x", 0.90, 0.552), ("x", 0.74, 0.552),
             ("x", 0.67, 0.49), ("x", 0.60, 0.385), ("x", 0.52, 0.30), ("x", 0.30, 0.278), ("x", -0.20, 0.262),
             ("x", -0.50, 0.255, "c")],
            [("x", 0.0, 0.22), ("x", 0.83, 0.40)], "side"),
)


# The carbon sill under the doors' teal, from behind the gill vent to the rear wheel arch (filled before the teal, so
# the teal stops at it)
CARBON_REGIONS = dict(
    sill=([("x", -0.50, 0.19, "c"), ("x", 0.935, 0.19, "c"), ("x", 0.935, 0.06, "c"), ("x", -0.50, 0.06, "c")],
          [("x", 0.0, 0.14), ("x", 0.6, 0.13)], "side"),
)


def tail_band(v1, cut, band=0.04, n=40):
    """The teal round the tail's light ring: its opening's outline (x, z) grown by `band`, seen from behind, with the
    lip under the ring (the carbon zone below z_max takes the rest)"""
    outer = v1.offset_poly(np.asarray(cut, float), band)
    q = np.vstack([outer, outer[:1]]); s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]
    t = np.linspace(0, s[-1], n, endpoint=False)
    pts = np.stack([np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])], 1)
    mid = v1.offset_poly(np.asarray(cut, float), band * 0.5)
    zt, zb = mid[:, 1].max(), mid[:, 1].min(); xe = np.abs(mid[:, 0]).max()
    zm = float(mid[np.argmax(np.abs(mid[:, 0])), 1])
    seeds = [("yb", 0.0, float(zt)), ("yb", 0.0, float(zb)), ("yb", float(xe), zm), ("yb", -float(xe), zm)]
    return ([("yb", float(x), float(z)) for x, z in pts], seeds, "sym")


def paint_carbon(v1, R, shell, pal, regions=CARBON_REGIONS):
    return paint_teal(v1, R, shell, pal, regions, material=pal["carbon"])


def paint_teal(v1, R, shell, pal, regions=TEAL_REGIONS, material=None):
    """Every region on both sides, in the teal unless told otherwise; returns the shell (cut anew) and the faces
    painted per region"""
    if not regions:
        return shell, {}
    todo, labels = [], []
    for name, (anchors, seeds, kind) in regions.items():
        if kind == "sym":
            todo.append((R.symmetric(anchors), seeds + R.mirrored(seeds)))
            labels.append(name)
        else:
            todo += [(anchors, seeds), (R.mirrored(anchors), R.mirrored(seeds))]
            labels += [name + "_l", name + "_r"]
    shell, counts = R.paint_regions(v1, shell, todo, material or pal["accent"], [pal["paint"]])
    return shell, dict(zip(labels, counts))


def geometric_zones(shell, pal, z=ZONES):
    """The concept's carbon lower tail, by position, over the paint and the teal (a thin teal lip stays under the ring)"""
    me = shell.data; n = len(me.polygons)
    names = [m.name for m in me.materials]
    if pal["carbon"].name not in names:
        me.materials.append(pal["carbon"]); names.append(pal["carbon"].name)
    ic = names.index(pal["carbon"].name)
    over = [names.index(n) for n in (pal["paint"].name, pal["accent"].name) if n in names]
    C = np.zeros((n, 3)); me.polygons.foreach_get("center", C.ravel())
    idx = np.zeros(n, np.int32); me.polygons.foreach_get("material_index", idx)
    rl = z["rear_lower"]
    sel = np.isin(idx, over) & (C[:, 1] > rl["y_min"]) & (C[:, 2] < rl["z_max"])
    idx[sel] = ic; me.polygons.foreach_set("material_index", idx); me.update()
    return int(sel.sum())

