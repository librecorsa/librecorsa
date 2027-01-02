"""Barrier kit, modelled in Blender (4.5 LTS). Builds a look-dev scene
of a piece in context and renders it with Cycles (lookdev settings: neutral sun + sky, calibrated exposure).

    blender -b --factory-startup --python scripts/shanghai/v2/kit_blender.py -- fence OUTDIR [--views views.json]

Axes here: x along the barrier, the track at -y (in front), z up. Metres.
"""

import math, sys, json
from pathlib import Path
import bpy, bmesh

argv = sys.argv[sys.argv.index("--") + 1 :]
piece, out = argv[0], Path(argv[1])
out.mkdir(parents=True, exist_ok=True)
opt = {argv[i][2:]: argv[i + 1] for i in range(2, len(argv) - 1) if argv[i].startswith("--")}
V2 = Path(__file__).resolve().parent
SRC = Path(__import__("os").environ.get("SHANGHAI_SCANS", Path(__file__).resolve().parent / "out/scans"))
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

# ---- spec (FIA 3502-2018 + 2026 footage) ---------------------------------------------------------------------------
WALL_H, WALL_T = 1.25, 0.30  # (2026 onboard: boards ~1.2 m tall fill the wall face)
POST_SPACING = 3.0
POST_W, POST_D = 0.10, 0.08  # rectangular hollow section (along x, across y)
POST_Y = WALL_T + 0.06  # posts behind the wall (FIA: posts on the side away from the track)
FENCE_VERT = 3.55  # vertical part of the fence, from the ground (2.3 m above the boards, 2026 onboard)
EXT_LEN, EXT_ANG = 0.60, 45.0  # the top extension: 0.6 m, 45 deg towards the track (adds 0.42 m: top 3.72 m)
CABLES_Z = [1.50, 1.90, 2.30, 2.70, 3.10, 3.50]  # horizontal tension cables at regular intervals, plus one on the extension
CABLE_D = 0.014
MESH_Y = POST_Y - POST_D / 2 - 0.035  # the mesh on the track side of the cables / posts


# ---- materials -----------------------------------------------------------------------------------------------------
def mat(name, rgb, rough=0.5, metal=0.0, tex=None, alpha_tex=None, scale=1.0, noise=0.0, normal=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Base Color"].default_value = (*rgb, 1)
    if tex or alpha_tex:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (scale, scale, scale)
        nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
        im = nt.nodes.new("ShaderNodeTexImage")
        im.image = bpy.data.images.load(str(tex or alpha_tex))
        nt.links.new(mp.outputs["Vector"], im.inputs["Vector"])
        if tex:
            nt.links.new(im.outputs["Color"], b.inputs["Base Color"])
        if alpha_tex:
            nt.links.new(im.outputs["Alpha"], b.inputs["Alpha"])
            m.blend_method = "HASHED" if hasattr(m, "blend_method") else None
        if normal:
            ni = nt.nodes.new("ShaderNodeTexImage")
            ni.image = bpy.data.images.load(str(normal))
            ni.image.colorspace_settings.name = "Non-Color"
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nt.links.new(mp.outputs["Vector"], ni.inputs["Vector"])
            nt.links.new(ni.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if noise:  # coating wear: roughness + colour variation
        n = nt.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = 18
        mx = nt.nodes.new("ShaderNodeMapRange")
        mx.inputs["To Min"].default_value = rough - noise
        mx.inputs["To Max"].default_value = rough + noise
        nt.links.new(n.outputs["Fac"], mx.inputs["Value"])
        nt.links.new(mx.outputs["Result"], b.inputs["Roughness"])
    return m


def obj(name, me, m=None):
    o = bpy.data.objects.new(name, me)
    sc.collection.objects.link(o)
    if m:
        o.data.materials.append(m)
    return o


def box(name, lo, hi, m, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = obj(name, me, m)
    o.scale = [(h - l) for l, h in zip(lo, hi)]
    o.location = [(h + l) / 2 for l, h in zip(lo, hi)]
    bpy.context.view_layer.update()
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.transform_apply(scale=True)
    o.select_set(False)
    if bevel:
        bv = o.modifiers.new("Bevel", "BEVEL")
        bv.width = bevel
        bv.segments = 2
        bv.limit_method = "ANGLE"
        o.modifiers.new("WN", "WEIGHTED_NORMAL")
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.uv.smart_project() if False else None
    return o


def tube_along(name, pts, prof_w, prof_d, m, round_=False, segs=12):
    """a tube following pts (list of xyz), rectangular (w x d) or round (diameter w) section"""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    sp = cu.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for p, q in zip(sp.points, pts):
        p.co = (*q, 1)
    if round_:
        cu.bevel_depth = prof_w / 2
        cu.bevel_resolution = segs // 4
    else:
        bp = bpy.data.curves.new(name + "_prof", "CURVE")
        s2 = bp.splines.new("POLY")
        s2.points.add(3)
        for p, q in zip(
            s2.points, [(-prof_w / 2, -prof_d / 2), (prof_w / 2, -prof_d / 2), (prof_w / 2, prof_d / 2), (-prof_w / 2, prof_d / 2)]
        ):
            p.co = (*q, 0, 1)
        s2.use_cyclic_u = True
        po = bpy.data.objects.new(name + "_prof", bp)
        cu.bevel_mode = "OBJECT"
        cu.bevel_object = po
    cu.use_fill_caps = True
    o = obj(name, cu, m)
    return o


# ---- pieces --------------------------------------------------------------------------------------------------------
def fence_bay(x0, mats):
    """one bay of debris fence (post at x0 + the mesh / cables to the next post)"""
    px = x0
    y = POST_Y
    th = math.radians(EXT_ANG)
    top_v = (px, y, FENCE_VERT)
    top_e = (px, y - math.sin(th) * EXT_LEN, FENCE_VERT + math.cos(th) * EXT_LEN)
    # post: vertical, a short radius at the bend, then the extension (as the 2026 posts: one bent section)
    bend = [(px, y, FENCE_VERT - 0.12)] + [
        (
            px,
            y - (1 - math.cos(a)) * 0.25 * 0 - math.sin(a) * 0.17,
            FENCE_VERT - 0.12 + math.sin(a) * 0.0 + (math.sin(a) * 0.17 / math.tan(th) if a else 0),
        )
        for a in []
    ]
    pts = [(px, y, 0.0), (px, y, FENCE_VERT - 0.10)]
    for k in range(1, 7):  # a 0.25 m radius bend from vertical to 45 deg
        a = th * k / 6
        r = 0.25
        pts.append((px, y - r * (1 - math.cos(a)), FENCE_VERT - 0.10 + r * math.sin(a)))
    a = th
    last = pts[-1]
    pts.append((px, last[1] - math.sin(a) * (EXT_LEN - 0.2), last[2] + math.cos(a) * (EXT_LEN - 0.2)))
    tube_along("Post", pts, POST_W, POST_D, mats["post"])
    box("BasePlate", (px - 0.13, y - 0.13, 0.0), (px + 0.13, y + 0.13, 0.016), mats["galv"], bevel=0.004)
    for dx in (-0.09, 0.09):
        for dy in (-0.09, 0.09):
            bpy.ops.mesh.primitive_cylinder_add(radius=0.012, depth=0.05, location=(px + dx, y + dy, 0.03))
            c = bpy.context.object
            c.data.materials.append(mats["galv"])
    for z in (0.35, 0.80):  # brackets tying the post to the wall's back face
        box("Bracket", (px - 0.05, WALL_T, z - 0.03), (px + 0.05, y - POST_D / 2, z + 0.03), mats["galv"], bevel=0.003)
    # cable clamps (U-bolts) on the track side of the post
    for zc in CABLES_Z:
        bpy.ops.mesh.primitive_torus_add(
            major_radius=0.03, minor_radius=0.006, location=(px, y - POST_D / 2 - 0.012, zc), rotation=(0, math.pi / 2, 0)
        )
        bpy.context.object.data.materials.append(mats["galv"])
    return pts


def fence_run(n, mats):
    L = n * POST_SPACING
    posts = [fence_bay(i * POST_SPACING, mats) for i in range(n + 1)]
    # cables: continuous, on the track side of the posts
    for zc in CABLES_Z:
        tube_along(
            "Cable", [(0, POST_Y - POST_D / 2 - 0.012, zc), (L, POST_Y - POST_D / 2 - 0.012, zc)], CABLE_D, 0, mats["galv"], round_=True
        )
    p = posts[0]
    ext0 = p[-1]  # extension cable at its tip
    tube_along("Cable", [(0, ext0[1] - 0.03, ext0[2] - 0.05), (L, ext0[1] - 0.03, ext0[2] - 0.05)], CABLE_D, 0, mats["galv"], round_=True)
    # mesh: vertical sheet from the wall top to the bend, then the angled sheet (one quad strip, chain-link alpha)
    prof = [(MESH_Y, WALL_H)] + [(q[1] - 0.045, q[2]) for q in p[1:]]
    me = bpy.data.meshes.new("Mesh")
    verts = []
    faces = []
    uvs = []
    for i, (yy, zz) in enumerate(prof):
        verts += [(0, yy, zz), (L, yy, zz)]
    for i in range(len(prof) - 1):
        faces.append((2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2))
    me.from_pydata(verts, [], faces)
    o = obj("ChainLink", me, mats["mesh"])
    uv = me.uv_layers.new()
    per = [0.0]
    for i in range(1, len(prof)):
        per.append(per[-1] + math.dist(prof[i], prof[i - 1]))
    for f in me.polygons:
        for li, vi in zip(f.loop_indices, f.vertices):
            uv.data[li].uv = (verts[vi][0] / 1.0, per[vi // 2] / 1.0)  # the texture is a 1 m tile


def wall_run(L, mats, board=None):
    box("Wall", (-1.0, 0.0, 0.0), (L + 1.0, WALL_T, WALL_H), mats["conc"], bevel=0.02)
    if board:  # boards on the wall's track face (2 cm proud)
        for i in range(int(L // 4)):
            b = box("Board", (i * 4.0 + 0.02, -0.03, 0.04), (i * 4.0 + 3.98, -0.008, 0.96), board[i % len(board)])
            b.data.uv_layers.new()
            _board_uv(b)


def _board_uv(o):
    me = o.data
    uv = me.uv_layers[0] if len(me.uv_layers) else me.uv_layers.new()
    xs = [v.co.x for v in me.vertices]
    zs = [v.co.z for v in me.vertices]
    x0, x1, z0, z1 = min(xs), max(xs), min(zs), max(zs)
    for f in me.polygons:
        for li, vi in zip(f.loop_indices, f.vertices):
            v = me.vertices[vi].co
            uv.data[li].uv = ((v.x - x0) / (x1 - x0), (v.z - z0) / (z1 - z0))


# ---- concrete walls (cast in place: 6 m bays, 15 mm sealant joints, 25 mm chamfers, drain slots at the foot) --------
def mesh_from(name, verts, faces, uvs, m):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    uv = me.uv_layers.new()
    k = 0
    for f in me.polygons:
        for li in f.loop_indices:
            uv.data[li].uv = uvs[k]
            k += 1
    for f in me.polygons:
        f.use_smooth = True  # smooth along the line; corners stay hard (separate verts per profile face)
    o = obj(name, me, m)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.mesh.merge_normals() if False else None
    o.select_set(False)
    return o


def path_pts(L, radius=None, n=None):
    """a barrier line along +x of length L (straight, or an arc of the given radius bending away from the track)"""
    n = n or max(2, int(L / 0.5) + 1)
    out = []
    for i in range(n):
        s = L * i / (n - 1)
        if radius:
            a = s / radius
            out.append((radius * math.sin(a), radius * (1 - math.cos(a)), s))
        else:
            out.append((s, 0.0, s))
    return out


def wall_sweep(name, pts, h, t, m, bay=6.0, gap=0.015, ch=0.025):
    """the wall along pts [(x, y, s)], its track face on the line, body behind (+y side of the travel's left...: the
    track is at -y for a line along +x). Bays of `bay` m with a `gap` m joint; UV u = s / 4 m, v = z / h (the wall
    texture: row 0 = the top)"""
    prof = [(0.0, -0.05), (0.0, h - ch), (ch, h), (t - ch, h), (t, h - ch), (t, -0.05)]  # (across into the wall, up)

    def at(sv):
        for (x0, y0, s0), (x1, y1, s1) in zip(pts, pts[1:]):
            if s0 <= sv <= s1:
                f = (sv - s0) / (s1 - s0)
                x, y = x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
                tx, ty = (x1 - x0), (y1 - y0)
                ln = math.hypot(tx, ty)
                return x, y, -ty / ln, tx / ln  # normal into the wall (left of +x = +y)
        x0, y0, s0 = pts[-1]
        (xa, ya, _), (xb, yb, _) = pts[-2], pts[-1]
        ln = math.hypot(xb - xa, yb - ya)
        return x0, y0, -(yb - ya) / ln, (xb - xa) / ln

    L = pts[-1][2]
    verts, faces, uvs = [], [], []
    b0 = 0.0
    while b0 < L - 1e-6:
        b1 = min(b0 + bay - gap, L)
        ss = [b0 + (b1 - b0) * k / max(1, int((b1 - b0) / 0.5)) for k in range(max(1, int((b1 - b0) / 0.5)) + 1)]
        rings = []
        for sv in ss:
            x, y, nx, ny = at(sv)
            rings.append([(x + nx * a, y + ny * a, z) for a, z in prof])
        per = [0.0]
        for k in range(1, len(prof)):
            per.append(per[-1] + math.dist(prof[k], prof[k - 1]))
        for k in range(len(prof) - 1):  # one strip per profile face, its verts shared along s
            z0, z1 = prof[k][1], prof[k + 1][1]
            v0, v1 = (0.985, 0.999) if k in (1, 2, 3) else (max(z0, 0) / h, max(z1, 0) / h)
            base = len(verts)
            verts += [r[k] for r in rings] + [r[k + 1] for r in rings]
            m_ = len(rings)
            for i in range(m_ - 1):
                faces.append((base + i, base + m_ + i, base + m_ + i + 1, base + i + 1))
                uvs += [(ss[i] / 4, v0), (ss[i] / 4, v1), (ss[i + 1] / 4, v1), (ss[i + 1] / 4, v0)]
        for i, ring in ((0, rings[0]), (len(rings) - 1, rings[-1])):  # bay end faces (seen inside the joint)
            base = len(verts)
            verts += ring
            faces.append(tuple(range(base, base + len(ring)))[:: (1 if i else -1)])
            uvs += [(0.5, 0.5)] * len(ring)
        b0 = b1 + gap
    o = mesh_from(name, verts, faces, uvs, m)
    sealant = mat("Sealant", (0.04, 0.04, 0.045), rough=0.6)  # the joints: a dark sealant strip 10 mm in
    sv = bay - gap / 2
    while sv < L:
        x, y, nx, ny = at(sv)
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=(x + nx * 0.01, y + ny * 0.01, h / 2))
        pl = bpy.context.object
        pl.scale = (gap * 1.2, 1, h - 0.02)
        pl.rotation_euler = (math.pi / 2, 0, math.atan2(ny, nx) + math.pi / 2)
        pl.data.materials.append(sealant)
        x, y, nx, ny = at(sv + 1.6)  # drain slot at the foot of each bay
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=(x - nx * 0.003, y - ny * 0.003, 0.06))
        ds = bpy.context.object
        ds.scale = (0.22, 0.10, 1)
        ds.rotation_euler = (math.pi / 2, 0, math.atan2(ny, nx) + math.pi / 2)
        ds.data.materials.append(sealant)
        sv += bay
    return o


def build_wall_scene():
    T = V2 / "parts/kit_tex"
    low = mat("Wall_Low", (1, 1, 1), rough=0.88, tex=T / "wall_low.png", normal=T / "wall_low_normal.png")
    tall = mat("Wall_Tall", (1, 1, 1), rough=0.88, tex=T / "wall_tall.png", normal=T / "wall_tall_normal.png")
    wall_sweep("Wall_Tall", [(x, y + 1.0, s) for x, y, s in path_pts(30.0, radius=45.0)], 2.8, 0.35, tall)
    wall_sweep("Wall_Low", [(x + 34.0, y, s) for x, y, s in path_pts(18.0)], 1.0, 0.30, low)


# ---- TecPro (booklet: 150 x 120 x 60 cm, convex nose + concave cradle, nest at 1.2 m pitch; grooves, oval top recess,
# strap slits); a printed sleeve can run over several blocks ------------------------------------------------------
TP_L, TP_H, TP_T, TP_R = 1.50, 1.20, 0.60, 0.30
TP_PITCH = TP_L - TP_R  # the nose sits in the next block's cradle


def tp_outline(d=0.0, n=14):
    """plan outline inset by d: straight sides at y = +-(R - d), convex nose (centre x = L/2 - R) radius R - d, concave
    cradle (centre x = -L/2) radius R + d"""
    cx_n, cx_c = TP_L / 2 - TP_R, -TP_L / 2
    r = TP_R - d
    pts = []
    for k in range(n + 1):  # nose: -90 -> 90 deg
        a = -math.pi / 2 + math.pi * k / n
        pts.append((cx_n + r * math.cos(a), r * math.sin(a)))
    rc = TP_R + d
    for k in range(n + 1):  # cradle: from +y back to -y, bulging into the block
        a = math.pi / 2 - math.pi * k / n
        th = math.asin(max(-1, min(1, r * math.sin(a) / rc)))
        pts.append((cx_c + rc * math.cos(th), r * math.sin(a)))
    return pts


def tecpro_block(name, m, origin, heading):
    """one block: rings of the outline up the height, inset where the moulded grooves are"""

    def bulge(z):
        return -0.008 * math.sin(math.pi * min(1.0, max(0.0, z / TP_H)))  # rotomoulded sides belly out ~8 mm

    levels = [(0.0, 0.014), (0.025, 0.0)]
    for zc in (0.40, 0.65, 0.90):  # three grooves, 36 mm high, 20 mm deep, soft edges
        levels += [(zc - 0.036, 0.0), (zc - 0.014, 0.020), (zc + 0.014, 0.020), (zc + 0.036, 0.0)]
    levels += [(TP_H - 0.06, 0.0), (TP_H - 0.025, 0.010), (TP_H - 0.006, 0.028), (TP_H, 0.05)]
    levels = [(z, d + bulge(z)) for z, d in levels]
    ca, sa = math.cos(heading), math.sin(heading)
    ox, oy = origin
    verts, faces, uvs = [], [], []
    rings = []
    for z, d in levels:
        ring = [(ox + x * ca - y * sa, oy + x * sa + y * ca, z) for x, y in tp_outline(d)]
        rings.append(ring)
    n = len(rings[0])
    per = [0.0]
    for k in range(1, n):
        per.append(per[-1] + math.dist(rings[0][k][:2], rings[0][k - 1][:2]))
    for i in range(len(rings) - 1):
        for k in range(n):
            k2 = (k + 1) % n
            base = len(verts)
            verts += [rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]]
            faces.append((base, base + 1, base + 2, base + 3))
            u0, u1 = per[k] / 1.5, (per[k2] if k2 else per[-1] + math.dist(rings[0][-1][:2], rings[0][0][:2])) / 1.5
            uvs += [(u0, levels[i][0] / TP_H), (u1, levels[i][0] / TP_H), (u1, levels[i + 1][0] / TP_H), (u0, levels[i + 1][0] / TP_H)]
    top = rings[-1]
    c = (sum(p[0] for p in top) / n, sum(p[1] for p in top) / n, TP_H)
    base = len(verts)
    verts += top + [c]
    for k in range(n):
        faces.append((base + k, base + (k + 1) % n, base + n))
        uvs += [(0, 0), (0, 0), (0, 0)]
    o = mesh_from(name, verts, faces, uvs, m)
    for f in o.data.polygons:
        f.use_smooth = True
    o.modifiers.new("WN", "WEIGHTED_NORMAL")
    return o


def build_tecpro_scene():
    T = V2 / "parts/kit_tex"
    orange = mat("TecPro_Orange", (1, 1, 1), rough=0.55, tex=T / "tecpro_orange.png")
    slit = mat("Slit", (0.02, 0.02, 0.02), rough=0.8)
    sleeve_img = V2 / "parts/kit_tex/sleeve_yellow.png"  # made by kit_tex.py at the sleeve's own length
    sleeve = mat("Sleeve", (1, 1, 1), rough=0.6, tex=sleeve_img)
    R = 30.0
    n = 12
    for i in range(n):  # a chain round a 30 m arc (bending away from the track)
        s = i * TP_PITCH
        a = s / R
        x, y = R * math.sin(a), R * (1 - math.cos(a))
        tecpro_block(f"TecPro_{i}", orange, (x - math.sin(a) * TP_T / 2, y + math.cos(a) * TP_T / 2), a)  # the track face on the line
        for zz in (0.25, 0.78) if not 3 <= i <= 8 else ():  # strap slits on the track face near the cradle end (not under the sleeve)
            bpy.ops.mesh.primitive_plane_add(
                size=1.0, location=(x - math.cos(a) * 0.52 + math.sin(a) * 0.003, y - math.sin(a) * 0.52 - 0.003 * math.cos(a), zz)
            )
            sl = bpy.context.object
            sl.scale = (0.012, 0.16, 1)
            sl.rotation_euler = (math.pi / 2, 0, a)
            sl.data.materials.append(slit)
            # the sleeve: printed vinyl over blocks 3..8, on each block's own face (12 mm proud), folded 12 cm over the top,
            # (held by straps that run through the blocks, not drawn)
        faces_pts = []
    for i in range(3, 9):
        s = i * TP_PITCH
        a = s / R
        x, y = R * math.sin(a), R * (1 - math.cos(a))
        ca, sa = math.cos(a), math.sin(a)
        nx, ny = sa, -ca  # the track side of the block (front face normal)
        for f in (-0.60, 0.45):  # the straight part of the face (cradle end .. nose start)
            faces_pts.append((x + ca * f + nx * 0.022, y + sa * f + ny * 0.022, a))  # 22 mm proud: clears the 8 mm bulge
    verts, faces_, uvs = [], [], []
    tot = sum(math.dist(faces_pts[k][:2], faces_pts[k + 1][:2]) for k in range(len(faces_pts) - 1))
    acc = 0.0
    for k in range(len(faces_pts) - 1):
        (xa, ya, aa), (xb, yb, ab) = faces_pts[k], faces_pts[k + 1]
        base = len(verts)
        ln = math.dist((xa, ya), (xb, yb))
        ua, ub = acc / tot, (acc + ln) / tot
        acc += ln
        ta, tb = (math.sin(aa) * -1, math.cos(aa)), (math.sin(ab) * -1, math.cos(ab))  # towards the block's top centre
        ia, ib = (-math.sin(aa), math.cos(aa)), (-math.sin(ab), math.cos(ab))  # inwards (away from the track)
        verts += [
            (xa, ya, 0.14),
            (xb, yb, 0.14),
            (xb, yb, TP_H - 0.03),
            (xa, ya, TP_H - 0.03),
            (xa + ia[0] * 0.14, ya + ia[1] * 0.14, TP_H + 0.008),
            (xb + ib[0] * 0.14, yb + ib[1] * 0.14, TP_H + 0.008),
        ]
        faces_ += [(base, base + 1, base + 2, base + 3), (base + 3, base + 2, base + 5, base + 4)]
        uvs += [(ua, 0.0), (ub, 0.0), (ub, 0.93), (ua, 0.93), (ua, 0.93), (ub, 0.93), (ub, 1.0), (ua, 1.0)]
    mesh_from("Sleeve", verts, faces_, uvs, sleeve)
    # (no straps drawn over the sleeve: TecPro's straps run through the blocks' internal slits)


# ---- tyre wall (car tyres stacked 5 high, 3 rows deep, bolted; belt-faced: 15 mm conveyor belt, rods + washers) ------
TY_RO, TY_RI, TY_W = 0.31, 0.19, 0.20  # 205/55 R15-ish: outer radius, bead radius, width


def tyre_mesh(name, m, segs=28):
    """one tyre: the cross-section (tread with rounded shoulders, sidewall bulge, bead) turned round the axis (z)"""
    prof = [
        (TY_RI, -0.080),
        (0.22, -0.090),
        (0.26, -0.096),
        (0.292, -0.0985),
        (0.306, -0.095),
        (TY_RO, -0.088),
        (TY_RO, 0.088),
        (0.306, 0.095),
        (0.292, 0.0985),
        (0.26, 0.096),
        (0.22, 0.090),
        (TY_RI, 0.080),
        (TY_RI + 0.004, 0.0),
    ]  # 55-profile: flat sidewalls, square shoulders (stacks press together)
    verts, faces, uvs = [], [], []
    for i in range(segs):
        a0, a1 = 2 * math.pi * i / segs, 2 * math.pi * (i + 1) / segs
        for k in range(len(prof)):
            (r0, z0), (r1, z1) = prof[k], prof[(k + 1) % len(prof)]
            base = len(verts)
            verts += [
                (r0 * math.cos(a0), r0 * math.sin(a0), z0 + TY_W / 2),
                (r0 * math.cos(a1), r0 * math.sin(a1), z0 + TY_W / 2),
                (r1 * math.cos(a1), r1 * math.sin(a1), z1 + TY_W / 2),
                (r1 * math.cos(a0), r1 * math.sin(a0), z1 + TY_W / 2),
            ]
            faces.append((base, base + 3, base + 2, base + 1))
            vk0, vk1 = k / (len(prof) - 1), min(1.0, (k + 1) / (len(prof) - 1))
            uvs += [(i / segs * 4, vk0), (i / segs * 4, vk1), ((i + 1) / segs * 4, vk1), ((i + 1) / segs * 4, vk0)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    uv = me.uv_layers.new()
    kk = 0
    for f in me.polygons:
        f.use_smooth = True
        for li in f.loop_indices:
            uv.data[li].uv = uvs[kk]
            kk += 1
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(me)
    bm.free()
    return me


def build_tyre_scene():
    T = V2 / "parts/kit_tex"
    rub = mat("Rubber", (1, 1, 1), rough=0.86, tex=T / "tyre.png", normal=T / "tyre_normal.png")
    belt = mat("Belt", (1, 1, 1), rough=0.72, tex=T / "belt.png", normal=SRC / "ambientcg/Rubber004/Rubber004_2K-JPG_NormalGL.jpg")
    steel = mat("Galvanised", (0.55, 0.56, 0.57), rough=0.42, metal=0.9, noise=0.1)
    me = tyre_mesh("Tyre", rub)
    me.materials.append(rub)
    rng = __import__("random").Random(4)
    L, rows, high = 12.0, 3, 5
    cols = int(L / (2 * TY_RO + 0.01))
    for c in range(cols):  # a run along +x: stacks of 5, 3 rows deep (front row at y = 0.33)
        for r in range(rows):
            for k in range(high):
                o = obj("Tyre", me)
                o.location = (c * (2 * TY_RO + 0.01) + TY_RO, 0.33 + r * (2 * TY_RO + 0.01), k * TY_W)
                o.rotation_euler = (rng.uniform(-0.02, 0.02), rng.uniform(-0.02, 0.02), rng.uniform(0, 6.28))
    # belt face: 15 mm conveyor belt hung on the front row, a slight sag between rods (every stack), from 0 to 1.05 m
    verts, faces, uvs = [], [], []
    n = cols * 8
    for i in range(n + 1):
        x = L * i / n
        sag = 0.012 * math.sin(math.pi * ((x / (2 * TY_RO + 0.01)) % 1)) ** 2
        verts += [(x, 0.0 + sag, 0.0), (x, 0.0 + sag, 1.05)]
    for i in range(n):
        faces.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1))
        uvs += [(i / n * L / 1.2, 0), ((i + 1) / n * L / 1.2, 0), ((i + 1) / n * L / 1.2, 1), (i / n * L / 1.2, 1)]  # v: 0 foot .. 1 top
    mesh_from("Belt", verts, faces, uvs, belt)
    box("BeltTop", (0.0, -0.015, 1.05), (L, 0.33 - TY_RO + 0.02, 1.06), belt)  # the belt's folded top edge
    for c in range(cols + 1):  # rods through each stack: washer + nut, 3 per stack
        x = c * (2 * TY_RO + 0.01)
        for z in (0.22, 0.55, 0.88):
            bpy.ops.mesh.primitive_cylinder_add(radius=0.045, depth=0.006, location=(x, -0.004, z), rotation=(math.pi / 2, 0, 0))
            bpy.context.object.data.materials.append(steel)
            bpy.ops.mesh.primitive_cylinder_add(radius=0.015, depth=0.03, location=(x, -0.018, z), rotation=(math.pi / 2, 0, 0), vertices=6)
            bpy.context.object.data.materials.append(steel)
    # a belt overlap at 2/3 of the run (belts come in lengths): a second sheet 15 mm proud for 0.4 m
    box("BeltOverlap", (L * 0.66, -0.03, 0.0), (L * 0.66 + 0.4, -0.015, 1.05), belt)


# ---- guard rail (double W-beam: 310 mm x 83 mm, rails at 0.5 / 0.85 m centres; C-posts every 2 m; spacer blocks;
# 8 splice bolts at each 4 m joint; fishtail end) --------------------------------------------------------------------
def wbeam(name, x0, x1, zc, m, y=0.0, flare=0.0):
    """a W-beam rail from x0 to x1 at centre height zc, its face at y; flare > 0: the first 1.5 m bends away from the
    track by `flare` m (a fishtail end)"""
    w, dp = 0.31 / 2, 0.083
    prof = [
        (dp, -w),
        (0.0, -w * 0.62),
        (0.0, -w * 0.42),
        (dp * 0.55, -w * 0.12),
        (dp * 0.55, w * 0.12),
        (0.0, w * 0.42),
        (0.0, w * 0.62),
        (dp, w),
    ]
    n = max(2, int((x1 - x0) / 0.25) + 1)
    xs = [x0 + (x1 - x0) * i / (n - 1) for i in range(n)]

    def yoff(x):
        f = max(0.0, 1 - (x - x0) / 1.5) if flare else 0.0
        return y + flare * f * f

    verts, faces, uvs = [], [], []
    for k in range(len(prof) - 1):
        (d0, z0), (d1, z1) = prof[k], prof[k + 1]
        base = len(verts)
        verts += [(x, yoff(x) + d0, zc + z0) for x in xs] + [(x, yoff(x) + d1, zc + z1) for x in xs]
        for i in range(n - 1):
            faces.append((base + i, base + i + 1, base + n + i + 1, base + n + i))
            uvs += [(xs[i] / 4, k / 8), (xs[i + 1] / 4, k / 8), (xs[i + 1] / 4, (k + 1) / 8), (xs[i] / 4, (k + 1) / 8)]
    o = mesh_from(name, verts, faces, uvs, m)
    sol = o.modifiers.new("Solid", "SOLIDIFY")
    sol.thickness = 0.003
    sol.offset = 1.0
    return o


def build_armco_scene():
    galv = mat("Galvanised_Rail", (0.62, 0.63, 0.64), rough=0.58, metal=0.75, noise=0.15)  # hot-dip galvanised: dull, light grey
    dark = mat("Rail_Painted", (0.03, 0.033, 0.036), rough=0.45, metal=0.2, noise=0.1)
    for y0, m in ((0.0, galv), (4.0, dark)):
        L = 16.0
        for seg in range(4):  # 4 m rail lengths; each overlaps the next by 0.3 m,
            x0, x1 = seg * 4.0, min(seg * 4.0 + 4.3, L)  # lapped 3 mm behind it (as bolted)
            for zc in (0.50, 0.85):
                wbeam("Rail", x0, x1, zc, m, y=y0 + (0.003 if seg % 2 else 0.0), flare=(0.5 if seg == 0 else 0.0))
            if seg < 3:
                for zc in (0.50, 0.85):  # splice bolts: 2 x 4 button heads over the lap
                    for dx in (0.05, 0.12, 0.19, 0.26):
                        for dz in (-0.06, 0.06):
                            bpy.ops.mesh.primitive_uv_sphere_add(
                                radius=0.011, location=(seg * 4.0 + 4.0 + dx, y0 - 0.002, zc + dz), segments=8, ring_count=4
                            )
                            bpy.context.object.data.materials.append(m)
        for i in range(1, int(L / 2) + 1):  # C-posts (100 x 50) every 2 m, spacer blocks to the rail
            x = i * 2.0
            box("Post", (x - 0.05, y0 + 0.24, -0.02), (x + 0.05, y0 + 0.29, 1.02), m, bevel=0.004)
            for zc in (0.50, 0.85):
                box("Spacer", (x - 0.04, y0 + 0.083, zc - 0.07), (x + 0.04, y0 + 0.24, zc + 0.07), m, bevel=0.003)


# ---- overhead banner gantry: two clad box legs on ballast blocks, a box beam
# across the track, printed fabric on every face ----------------------------------------------------------------------
def clad_box(name, lo, hi, m_front, m_side, along="x", uv_len=None):
    """a box whose two long faces carry the banner (UV 0..1 over the face), ends and top/bottom plain"""
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    V = [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), (x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)]
    if along == "x":
        fr = [((0, 1, 2, 3), [(0, 0), (1, 0), (1, 1), (0, 1)]), ((5, 4, 7, 6), [(0, 0), (1, 0), (1, 1), (0, 1)])]
        ot = [(1, 5, 6, 2), (4, 0, 3, 7), (3, 2, 6, 7), (4, 5, 1, 0)]
    else:  # a leg: banners on the faces looking along x
        fr = [((4, 0, 3, 7), [(0, 0), (1, 0), (1, 1), (0, 1)]), ((1, 5, 6, 2), [(0, 0), (1, 0), (1, 1), (0, 1)])]
        ot = [(0, 1, 2, 3), (5, 4, 7, 6), (3, 2, 6, 7), (4, 5, 1, 0)]
    mesh_from(name + "_print", V, [f for f, _ in fr], [uv for _, u in fr for uv in u], m_front)
    mesh_from(name + "_plain", V, ot, [(0, 0)] * 16, m_side)


def build_cantilever_scene():
    """one-legged gantry (T3-T4, T7-T8): a heavier leg (1.2 x 1.0 m) off the track on a big ballast
    block, the beam reaching 14 m over the track, its far end free"""
    T = V2 / "parts/kit_tex"
    banner = mat("Gantry_Banner", (1, 1, 1), rough=0.75, tex=T / "gantry_banner_navy14.png")
    leg = mat("Gantry_Leg", (1, 1, 1), rough=0.75, tex=T / "gantry_leg_navy.png")
    navy = mat("Gantry_Navy", (0.012, 0.018, 0.06), rough=0.7)
    conc = mat("Ballast", (1, 1, 1), rough=0.9, tex=T / "wall_low.png", normal=T / "wall_low_normal.png")
    reach, h0, bh, d = 14.0, 6.2, 1.8, 0.8
    lw = 1.2  # beam reach from the leg's track side
    box("Ballast", (-1.0 - lw, -0.6, 0.0), (1.0, d + 0.6, 0.8), conc, bevel=0.02)
    clad_box("Leg", (-lw, 0.0, 0.8), (0.0, d, h0), leg, navy, along="x")
    clad_box("Beam", (-lw, 0.0, h0), (reach, d, h0 + bh), banner, navy)
    box("Edge", (-4, -6.0, 0.0), (reach + 6, -5.88, 0.004), mat("Line", (0.85, 0.85, 0.83), rough=0.6))


def build_gantry_scene():
    T = V2 / "parts/kit_tex"
    banner = mat("Gantry_Banner", (1, 1, 1), rough=0.75, tex=T / "gantry_banner_navy.png")
    leg = mat("Gantry_Leg", (1, 1, 1), rough=0.75, tex=T / "gantry_leg_navy.png")
    navy = mat("Gantry_Navy", (0.012, 0.018, 0.06), rough=0.7)
    conc = mat("Ballast", (1, 1, 1), rough=0.9, tex=T / "wall_low.png", normal=T / "wall_low_normal.png")
    span, h0, bh, d = 24.0, 6.2, 1.8, 0.8  # beam: 24 m between the legs' outsides, 6.2 m clear
    for x in (0.0, span - d):  # legs (0.8 x 0.8 m) on 1.6 m ballast blocks
        box("Ballast", (x - 0.4, -0.4, 0.0), (x + d + 0.4, d + 0.4, 0.6), conc, bevel=0.02)
        clad_box("Leg", (x, 0.0, 0.6), (x + d, d, h0), leg, navy, along="x")  # printed faces towards the oncoming cars, like the beam
    clad_box("Beam", (0.0, 0.0, h0), (span, d, h0 + bh), banner, navy)
    # the track under it (a strip of asphalt with edge lines) so the scale reads
    box("Edge", (-4, -6.0, 0.0), (span + 4, -5.88, 0.004), mat("Line", (0.85, 0.85, 0.83), rough=0.6))


# ---- braking-distance boards (T14 "50" board, 2026): 1.4 x 0.8 m panel, rounded edges, on a low black stand --------
def build_boards_scene():
    T = V2 / "parts/kit_tex"
    black = mat("Stand", (0.02, 0.021, 0.023), rough=0.6, metal=0.2)
    for i, n in enumerate((200, 150, 100, 50)):
        face = mat(f"Brake_{n}", (1, 1, 1), rough=0.55, tex=T / f"brake_{n}.png")
        x = i * 6.0
        b = box(f"Board_{n}", (x, 0.0, 0.32), (x + 1.4, 0.07, 1.12), black, bevel=0.015)
        p = box(f"Face_{n}", (x + 0.01, -0.004, 0.33), (x + 1.39, 0.0, 1.11), face)
        _board_uv(p)
        for lx in (x + 0.25, x + 1.15):  # two legs + feet
            box("Leg", (lx - 0.04, 0.02, 0.0), (lx + 0.04, 0.06, 0.34), black, bevel=0.005)
            box("Foot", (lx - 0.06, -0.25, 0.0), (lx + 0.06, 0.32, 0.04), black, bevel=0.005)


# ---- banners on the fence (2026: a second row of printed vinyl above the wall boards, e.g. T6, T14): vinyl on the mesh
# between posts, tied at grommets, a slight sag --------------------------------------------------------------------
def fence_banners(n, mats_by_bay, z0=1.10, z1=1.95):
    ties = mat("Ties", (0.02, 0.02, 0.02), rough=0.7)
    for i in range(n):
        x0, x1 = i * POST_SPACING + 0.12, (i + 1) * POST_SPACING - 0.12
        y = MESH_Y - 0.012
        verts, faces, uvs = [], [], []
        m_ = 12
        for k in range(m_ + 1):
            x = x0 + (x1 - x0) * k / m_
            sag = 0.012 * math.sin(math.pi * k / m_)
            verts += [(x, y, z0 - sag), (x, y, z1 - sag * 0.4)]
        for k in range(m_):
            faces.append((2 * k, 2 * k + 2, 2 * k + 3, 2 * k + 1))
            uvs += [(k / m_, 0), ((k + 1) / m_, 0), ((k + 1) / m_, 1), (k / m_, 1)]
        mesh_from("FenceBanner", verts, faces, uvs, mats_by_bay[i % len(mats_by_bay)])
        for x in (x0 + 0.05, (x0 + x1) / 2, x1 - 0.05):  # cable ties at the grommets, top and bottom
            for z in (z1 - 0.03, z0 + 0.03):
                box("Tie", (x - 0.012, y - 0.008, z - 0.004), (x + 0.012, y + 0.02, z + 0.004), ties)


# ---- a gate: two staggered wall ends overlapping by 3 m (a car cannot leave through it), a double mesh gate across
# the gap behind (marshal / recovery access) ------------------------------------------------------------------------
def build_gate_scene():
    T = V2 / "parts/kit_tex"
    low = mat("Wall_Low", (1, 1, 1), rough=0.88, tex=T / "wall_low.png", normal=T / "wall_low_normal.png")
    galv = mat("Galvanised", (0.55, 0.56, 0.57), rough=0.42, metal=0.9, noise=0.1)
    mesh = mat("ChainLink", (0.04, 0.042, 0.045), rough=0.5, metal=0.4, alpha_tex=T / "chainlink.png")
    wall_sweep("WallA", [(x, y, s) for x, y, s in path_pts(14.0)], 1.0, 0.30, low)  # first wall, track face on y = 0
    wall_sweep("WallB", [(x + 11.0, y + 4.5, s) for x, y, s in path_pts(14.0)], 1.0, 0.30, low)  # second wall 4.5 m behind, overlapping 3 m
    for x0 in (8.0, 10.5):  # the gate leaves (2.5 m each) between the walls, at the back
        y = 2.4
        tube_along(
            "GateFrame", [(x0, y, 0.05), (x0 + 2.45, y, 0.05), (x0 + 2.45, y, 2.0), (x0, y, 2.0), (x0, y, 0.05)], 0.05, 0, galv, round_=True
        )
        tube_along("GateBrace", [(x0, y, 0.05), (x0 + 2.45, y, 2.0)], 0.04, 0, galv, round_=True)
        me = bpy.data.meshes.new("GateMesh")
        me.from_pydata(
            [(x0, y - 0.01, 0.05), (x0 + 2.45, y - 0.01, 0.05), (x0 + 2.45, y - 0.01, 2.0), (x0, y - 0.01, 2.0)], [], [(0, 1, 2, 3)]
        )
        uv = me.uv_layers.new()
        [setattr(uv.data[i], "uv", c) for i, c in enumerate([(0, 0), (2.45, 0), (2.45, 1.95), (0, 1.95)])]
        obj("GateMesh", me, mesh)
    for x in (7.95, 13.0):  # gate posts
        box("GatePost", (x - 0.06, 2.34, 0.0), (x + 0.06, 2.46, 2.2), galv, bevel=0.005)


# ---- loose tyre stacks (pit-entry gore, 2026): stacks of 5 strapped together ---------------------------------------
def build_stacks_scene():
    T = V2 / "parts/kit_tex"
    rub = mat("Rubber", (1, 1, 1), rough=0.86, tex=T / "tyre.png", normal=T / "tyre_normal.png")
    strap = mat("Strap_Orange", (0.85, 0.25, 0.03), rough=0.6)
    me = tyre_mesh("Tyre", rub)
    me.materials.append(rub)
    rng = __import__("random").Random(9)
    for c, (x, y) in enumerate([(0, 0), (0.63, 0.05), (1.26, 0.0), (0.3, 0.6), (0.95, 0.62), (1.6, 0.58)]):
        hgt = 5 if c < 3 else 6
        for k in range(hgt):
            o = obj("Tyre", me)
            o.location = (x + rng.uniform(-0.015, 0.015), y + rng.uniform(-0.015, 0.015), k * TY_W)
            o.rotation_euler = (0, 0, rng.uniform(0, 6.28))
        for a in (0.0, math.pi / 2):  # two straps over the stack
            box("Strap", (x - TY_RO - 0.004, y - 0.02, 0.0), (x + TY_RO + 0.004, y + 0.02, hgt * TY_W + 0.006), strap) if a == 0 else box(
                "Strap", (x - 0.02, y - TY_RO - 0.004, 0.0), (x + 0.02, y + TY_RO + 0.004, hgt * TY_W + 0.006), strap
            )


# ---- scene ---------------------------------------------------------------------------------------------------------
def materials():
    T = V2 / "parts/kit_tex"
    T.mkdir(parents=True, exist_ok=True)
    from PIL import Image as _I  # noqa (Blender's python has no PIL: textures come pre-made)

    return {}


def build_fence_scene():
    import numpy as _np  # noqa

    mesh_png = V2 / "parts/kit_tex/chainlink.png"
    M = {
        "post": mat("Post_Coated", (0.035, 0.038, 0.042), rough=0.55, metal=0.3, noise=0.12),
        "galv": mat("Galvanised", (0.55, 0.56, 0.57), rough=0.42, metal=0.9, noise=0.1),
        "mesh": mat("ChainLink", (0.04, 0.042, 0.045), rough=0.5, metal=0.4, alpha_tex=mesh_png),
        "conc": mat(
            "Concrete",
            (0.6, 0.6, 0.59),
            rough=0.9,
            tex=SRC / "ambientcg/Concrete034/Concrete034_2K-JPG_Color.jpg",
            scale=0.25,
            normal=SRC / "ambientcg/Concrete034/Concrete034_2K-JPG_NormalGL.jpg",
        ),
    }
    boards = [
        mat(f"Board_{k}", (1, 1, 1), rough=0.6, tex=V2 / f"out/brand/lc_{k}.png") for k in ("wordmark_black", "name_black", "lockup_black")
    ]
    n = 6
    wall_run(n * POST_SPACING, M, boards)
    fence_run(n, M)
    fence_banners(
        n, [mat(f"Banner_{k}", (1, 1, 1), rough=0.75, tex=V2 / f"out/brand/lc_{k}.png") for k in ("wordmark_yellow", "name_yellow")]
    )
    # auto-UV for boxes (concrete): cube projection in world metres
    for o in sc.objects:
        if o.type == "MESH" and o.name.startswith("Wall"):
            bpy.context.view_layer.objects.active = o
            o.select_set(True)
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.cube_project(cube_size=4.0)
            bpy.ops.object.mode_set(mode="OBJECT")
            o.select_set(False)


if piece == "fence":
    build_fence_scene()
elif piece == "wall":
    build_wall_scene()
elif piece == "tecpro":
    build_tecpro_scene()
elif piece == "tyre":
    build_tyre_scene()
elif piece == "armco":
    build_armco_scene()
elif piece == "gantry":
    build_gantry_scene()
elif piece == "cantilever":
    build_cantilever_scene()
elif piece == "boards":
    build_boards_scene()
elif piece == "gate":
    build_gate_scene()
elif piece == "stacks":
    build_stacks_scene()

# ---- look-dev render (same lighting as lookdev.py) -----------------------------------------------------------------
exec(compile((V2 / "lookdev_env.py").read_text(), "lookdev_env.py", "exec"))
views = (
    json.loads(Path(opt["views"]).read_text())
    if "views" in opt
    else [
        {"name": f"{piece}_eye", "pos": [-3.0, -6.0, 1.15], "look": [9.0, 1.0, 1.6], "fov": 60},
        {"name": f"{piece}_close", "pos": [5.2, -2.2, 1.7], "look": [6.0, 0.4, 2.6], "fov": 50},
        {"name": f"{piece}_far", "pos": [-12.0, -28.0, 2.5], "look": [9.0, 0.0, 1.8], "fov": 35},
    ]
)
for v in views:
    render_view(v["name"], v["pos"], v["look"], v.get("fov", 50))
bpy.ops.wm.save_as_mainfile(filepath=str(out / f"{piece}.blend"))
print("kit_blender done", out)
