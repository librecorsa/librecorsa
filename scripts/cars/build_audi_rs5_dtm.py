"""
Audi RS 5 DTM (2019 / 2020, "Class 1"), modelled from the ground up for LibreCorsa.

The body is an implicit solid (audi_rs5_dtm/field.py) built on the 2019 DTM Technical Regulations' reference points
(wheelbase, plan contour, design line, arches, roof and glass lines) and corrected against five photographs of the 2019
car whose cameras were solved together. Lamps, glass, vents and shut lines were traced on those photographs and
projected onto it (outlines.py). shell.py turns it into triangles with exact normals; parts.py adds the aero, lamps,
wing and mirrors; corners.py the suspension and the wheel carriers, as parts the game moves; livery.py paints one
picture over the whole shell; cockpit.py builds the Class 1 cabin and its wheel after photographs of the real ones. The mesh tools, the seat's surface and the wheels' come from the
LC-GT3 (lc_gt3_v2).

  python3 scripts/cars/build_audi_rs5_dtm.py [--out public/cars/audi-rs5-dtm/model/audi-rs5-dtm.glb]
      (Python 3.13, `pip install bpy==5.3.1 pillow scipy`; node, with `npm ci` run in the repository)
      [--renders DIR] [--views front34,rear34] [--samples 32] [--res 1600x900] [--blend FILE]
      [--livery PICTURE] [--template PICTURE] [--tex 4096] [--grid 0.006] [--no-badges]

No part is copied from another model. The photographs are not needed to build and are not in the repository.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import os
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
DATA = os.path.join(HERE, "audi_rs5_dtm")
sys.path[:0] = [p for p in (DATA, os.path.join(HERE, "lc_gt3_v2"), HERE) if p not in sys.path]

import build_lc_gt3_body as v1  # noqa: E402
import cockpit as CAB  # noqa: E402
import corners as CO  # noqa: E402
import field as F  # noqa: E402
import kit as KIT  # noqa: E402
import livery as LV  # noqa: E402
import parts as PARTS  # noqa: E402
import shell as SH  # noqa: E402
import wheels as WH  # noqa: E402
import lc_gt3_cockpit as CK  # noqa: E402
import lc_gt3_materials as MAT  # noqa: E402

SOURCE = {
    "title": "Audi RS 5 DTM (2019-2020)",
    "author": "LibreCorsa contributors",
    "note": "Modelled procedurally by scripts/cars/build_audi_rs5_dtm.py. Not made, endorsed or sponsored by Audi AG or the DTM; their names and marks belong to them",
}
BADGES = ("BADGE_RINGS_FRONT", "BADGE_RINGS_REAR")
BRAKE_LED, RAIN_LED = "lc_brake_light_led", "lc_rain_light_led"
BRAKE_FLASH_HZ = 4.0                                         # the regulations ask for flashing, not how fast: an estimate


def configure():
    """The LC-GT3 script's module constants, for this car"""
    v1.WHEELBASE = 2.750                                     # regulations: 2750 +-10 mm
    v1.FRONT_AXLE_Y, v1.REAR_AXLE_Y = -1.375, 1.375
    v1.TRACK_F, v1.TRACK_R = 1.600, 1.580
    v1.TYRE_R = {"F": 0.3425, "R": 0.3560}                   # complete wheels: 685 and 712 mm at most
    v1.TYRE_W = {"F": 0.322, "R": 0.342}
    v1.CAMBER_DEG = {"F": -3.0, "R": -1.8}
    v1.DRIVER_X = 0.36
    v1.STEER_PIVOT = Vector((0.36, 0.060, 0.745))
    v1.SOURCE = SOURCE
    CK.EYE = (0.352, 0.450, 0.945)                           # regulations: the helmet behind x = 1745 mm, under z = 1000
    CK.FLOOR_Z = 0.110
    CK.FIREWALL_Y = -0.905
    CK.DASH_Z = 0.800
    CK.SEAT_AT = (0.360, -0.030)
    CK.SEAT_STATIONS = CAB.SEAT
    CK.HOOP_Y = 0.850
    CK.BULKHEAD_Y = 0.900
    CK.HEADER_Y = -0.02
    CK.REV_RANGE = (7000.0, 8500.0)                          # the first shift light and the shift point; the limit is 9500
    return WH.setup()


def palette():
    p = v1.palette()

    def m(name, *args, **kw):
        # v1.mat hands back the material it already has under a name: here this car's own values win
        old = v1.MATS.pop(name, None)
        if old:
            old.name = name + "_base"
        return v1.mat(name, *args, **kw)

    p.update({
        "livery": m("carbody_livery", (0.3, 0.3, 0.3), rough=0.35, coat=1.0),
        "accent": m("body_paint_accent", (0.42, 0.004, 0.012), rough=0.35, coat=1.0),
        "mesh": m("grille_mesh_insert", (0.03, 0.03, 0.03), rough=0.7),
        "void": m("trim_void_black", (0.002, 0.002, 0.002), rough=1.0),
        "house": m("interior_wheelhouse_carbon", (0.016, 0.016, 0.017), rough=0.8),
        "steel": m("metal_steel_bright", (0.52, 0.52, 0.53), metallic=1.0, rough=0.35),
        "steel_dark": m("metal_steel_dark", (0.12, 0.12, 0.125), metallic=1.0, rough=0.45),
        "alu": m("metal_alloy_machined", (0.72, 0.72, 0.73), metallic=1.0, rough=0.30),
        "titanium": m("exhaust_titanium", (0.55, 0.5, 0.45), metallic=1.0, rough=0.3),
        "carrier": m("hub_carrier_alloy", (0.30, 0.30, 0.31), metallic=1.0, rough=0.42),
        "boot": m("rubber_boot_black", (0.010, 0.010, 0.010), rough=0.8),
        "rubber": m("rubber_wiper_black", (0.008, 0.008, 0.008), rough=0.7),
        "wood": m("skid_block_timber", (0.10, 0.062, 0.034), rough=0.85),
        "tow": m("tow_loop_red", (0.62, 0.012, 0.012), rough=0.45),
        "trim": m("glass_frit_black", (0.004, 0.004, 0.0045), rough=0.12),
        # "headlight" and "taillight" in a name make the game light it (car-headlights.ts); the rest of a lamp stays dark
        # (red LEDs at about 2: brighter, and the game's tone mapping turns them orange)
        "light_rear": m("lc_taillight_ring", (0.6, 0.012, 0.012), emission=(1.0, 0.010, 0.007), emit_strength=1.6),
        "projector": m("lc_headlight_projector", (0.60, 0.66, 0.72), rough=0.03),
        "lamp_chrome": m("lamp_reflector_chrome", (0.62, 0.62, 0.64), metallic=1.0, rough=0.15),
        "lamp_housing": m("lamp_tray_black", (0.003, 0.003, 0.0035), rough=0.45),
        "lamp_lens": m("lamp_glass_clear", (0.010, 0.011, 0.012), rough=0.03, alpha=0.14),
        "tail_lens": m("lamp_glass_red", (0.10, 0.002, 0.003), rough=0.04, alpha=0.38),
        "tail_tray": m("lamp_tray_red", (0.016, 0.001, 0.0012), rough=0.35),
        "light_brake": m(BRAKE_LED, (0.20, 0.006, 0.006), rough=0.25),                  # dark until ext_fx() lights them
        "light_rain": m(RAIN_LED, (0.20, 0.006, 0.006), rough=0.25),
        "rain_lens": m("lamp_glass_rain", (0.10, 0.004, 0.004), rough=0.15, alpha=0.30),
        "disc": m("brake_disc_cc", (0.045, 0.045, 0.047), metallic=0.3, rough=0.42),    # not "carbon": the game would lacquer it
        "caliper": m("brake_caliper_gold", (0.42, 0.25, 0.045), metallic=0.55, rough=0.36),
        "nut": m("hub_nut_alloy", (0.06, 0.06, 0.065), metallic=1.0, rough=0.35),
        "steer_plate": m("steer_plate_alloy_black", (0.030, 0.030, 0.033), metallic=1.0, rough=0.42),
        "belt": m("interior_seat_belt", (0.42, 0.006, 0.012), rough=0.8),
    }, **CAB.palette(m))
    return p


SPECS = {
    "body_paint_accent": dict(color=(0.42, 0.004, 0.012), rough=0.38, metal=0.0, coat=1.0, coat_rough=0.03),
    "hub_carrier_alloy": dict(color=(0.30, 0.30, 0.31), rough=0.42, metal=1.0),
    "interior_wheelhouse_carbon": dict(set="carbon", uv="auto", tile="carbon", color=(0.018, 0.018, 0.019), rough=1.0, metal=1.0, normal=0.6),
    "steer_plate_alloy_black": dict(color=(0.030, 0.030, 0.033), rough=0.42, metal=1.0),
    "interior_seat_belt": dict(set="fabric", uv="auto", tile="belt", color=(0.42, 0.006, 0.012), rough=1.0, metal=1.0, normal=0.7, sheen=(0.4, 0.5)),
    "rim_alloy_black": dict(color=(0.016, 0.016, 0.018), rough=0.38, metal=0.0),
    "hub_nut_alloy": dict(color=(0.58, 0.58, 0.60), rough=0.28, metal=1.0),
}


def load_shell(grid):
    """The polygonised shell; kept in the temp folder until the modules that shape it change"""
    h = hashlib.sha1(str(grid).encode())
    for f in ("field.py", "outlines.py", "mesher.py", "shell.py", "simplify.mjs"):
        h.update(open(os.path.join(DATA, f), "rb").read())
    path = os.path.join(tempfile.gettempdir(), f"audi-rs5-dtm-shell-{h.hexdigest()[:12]}.npz")
    if not os.path.isfile(path):
        s = SH.build(grid, log=lambda *a: print("[rs5-dtm shell]", *a, flush=True))
        s.save(path)
    return SH.Shell.load(path)


ZONE_MATERIAL = {"paint": "livery", "strip_front": "livery", "strip_rear": "livery", "house": "house", "trim": "trim",
                 "glass_screen": "glass", "glass_door": "glass", "glass_quarter": "glass", "glass_rear": "glass",
                 "gap": "void", "gap_hatch": "void"}


def build_exterior(pal, opts):
    """(shell objects, part objects, the shell as one object for fitting the cabin)"""
    s = load_shell(opts.grid)
    R, L = s.zones(1), s.zones(-1)
    atlas = LV.Atlas(opts.tex)
    objs, plain = [], {}
    for side, zones in (("R", R), ("L", L)):
        for name, (V, T, N) in zones.items():
            if name not in ZONE_MATERIAL:
                continue
            mat = ZONE_MATERIAL[name]
            uv = atlas.add(V, T, 1 if name.startswith("strip") else 0) if mat == "livery" else None
            if mat == "void":                                            # shut lines are grooves, 3 mm deep
                fl, walls = KIT.recess(V, T, lambda P: P - KIT.normals_at(P) * 0.003)
                for k_, (P, f) in enumerate((fl, walls)):
                    o = v1.mesh_from(f"shell_{name}_{side}{k_}", KIT.to_bl(P), f if side == "R" or k_ == 0 else f, pal[mat])
                    v1.shade_smooth(o, 30)
                    objs.append(o)
                continue
            objs.append(KIT.shell_object(f"shell_{name}_{side}", V, T, N, pal[mat], uv))
            plain.setdefault("glass_window_tint" if mat == "glass" else "body", []).append((V, T))
    k = KIT.Kit()
    PARTS.build(k, R)
    # barge boards and shoeboxes carry the livery too: flat pieces, on the sides' own charts
    for key in [q for q in k.buckets if q[0] == "livery_side"]:
        Vs, Fs, _ = k.buckets.pop(key)
        V = np.concatenate(Vs)
        me = v1.mesh_from("barge_boards", KIT.to_bl(V), Fs, pal["livery"])
        KIT.bmesh_out(me, triangulate=True)
        T = np.array([tuple(p.vertices) for p in me.data.polygons])
        side = V[T].mean(1)[:, 1] > 0
        uv = np.zeros((len(T), 3, 2))
        for m, chart in ((side, "right"), (~side, "left")):
            uv[m] = atlas.add(V, T[m], 0, force=chart)
        me.data.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.astype(np.float32).ravel())
        v1.shade_smooth(me, 12)
        objs.append(me)
    parts = k.objects(v1, pal, "part")
    moving = {}
    for name, make in (("WING", PARTS.wing_plane), ("WIPER", PARTS.wiper)):
        kw = KIT.Kit()
        make(kw)
        moving[name] = v1.join(kw.objects(v1, pal, name.lower()), name)
    if opts.no_badges:
        for o in [o for o in parts if o.name.startswith("BADGE_")]:
            parts.remove(o)
            bpy.data.objects.remove(o, do_unlink=True)
    print("[rs5-dtm] parts", v1.tri_count(parts), "shell", v1.tri_count(objs), flush=True)

    # the livery's picture
    if opts.template:
        atlas.template().save(opts.template)
    tex = os.path.join(tempfile.mkdtemp(prefix="rs5-dtm-"), "audi_rs5_dtm_livery.jpg")
    if opts.livery:
        from PIL import Image
        Image.open(opts.livery).convert("RGB").resize((opts.tex, opts.tex)).save(tex, quality=92)
    else:
        atlas.bake(LV.works_livery()).save(tex, quality=91)
    nt = pal["livery"].node_tree
    img = nt.nodes.new("ShaderNodeTexImage")
    img.image = bpy.data.images.load(tex)
    nt.links.new(img.outputs["Color"], nt.nodes["Principled BSDF"].inputs["Base Color"])

    # one plain shell for the cabin to measure itself against
    V, T, mi, n = [], [], [], 0
    for i, key in enumerate(("body", "glass_window_tint")):
        for v, t in plain[key]:
            V.append(KIT.to_bl(v)); T.append(t + n); mi += [i] * len(t); n += len(v)
    fit = v1.mesh_from("fit_shell", np.concatenate(V), np.concatenate(T), None)
    fit.data.materials.append(v1.mat("body_paint_fit", (0.5, 0.5, 0.5)))
    fit.data.materials.append(pal["glass"])
    fit.data.polygons.foreach_set("material_index", mi)
    return objs, parts, fit, moving


def trim(objs, planar=1.5, ratio=None):
    """Flat areas merged, then a collapse to `ratio` of what is left; sharp edges and materials are kept. The ribbed air
    hose in the driver's view stays as it is: a collapse crumples it"""
    for o in objs:
        if o.type != "MESH" or len(o.data.polygons) < 50 or o.name.startswith(("REVLED", "MIRROR_")) or o.name.endswith(f"boot_{CAB.HOSE_ANGLE}"):
            continue
        d = o.modifiers.new("planar", "DECIMATE")
        d.decimate_type, d.angle_limit, d.delimit = "DISSOLVE", math.radians(planar), {"SHARP", "MATERIAL"}
        if ratio:
            c = o.modifiers.new("collapse", "DECIMATE")
            c.decimate_type, c.ratio = "COLLAPSE", ratio
        me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        o.modifiers.clear()
        o.data = me
    return objs


def _grid(n):
    return np.array([(i, j, n - i - j) for i in range(n + 1) for j in range(n + 1 - i)]) / n


_COARSE, _FINE = _grid(5), _grid(26)


def outside(P):
    """How far points in Blender's frame lie outside the bodywork, metres (negative inside), and the way out"""
    x = P[:, 1] + v1.WHEELBASE / 2
    sgn = np.where(P[:, 0] > 0, -1.0, 1.0)                    # Blender's +X is the car's left
    R = np.stack([x, np.abs(P[:, 0]), P[:, 2] - KIT.RIDE_F - x * ((KIT.RIDE_R - KIT.RIDE_F) / v1.WHEELBASE)], 1)
    f = F.at(SH.outer_field, R)
    def way(m):
        g = F.gradient(SH.outer_field, R[m])
        g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
        return np.stack([-g[:, 1] * sgn[m], g[:, 0], g[:, 2]], 1)
    return f, way


def into_tub(objs, clear=0.004):
    """The LC-GT3's cabin reaches out to its sills. Here the monocoque's sides stand 0.60 m off the centre line under the
    door line, with the side ducts outside them, and the rear wheels' houses come in to 0.58 m. Whatever still comes
    within `clear` of the bodywork's surface is pushed back under it."""
    for o in objs:
        if o.type != "MESH" or not len(o.data.polygons):
            continue
        me = o.data
        co = np.empty(len(me.vertices) * 3, np.float32)
        me.vertices.foreach_get("co", co)
        P = co.reshape(-1, 3).astype(np.float64)
        lim = np.where(P[:, 2] < 0.345, 0.588, 9.0)
        lim = np.where((P[:, 1] > 0.93) & (P[:, 2] < 0.72), 0.565, lim)
        P[:, 0] = np.clip(P[:, 0], -lim, lim)
        for _ in range(12):
            me.vertices.foreach_set("co", P.astype(np.float32).ravel())
            me.update()                                      # a polygon can split into other triangles once it has moved
            me.calc_loop_triangles()
            T = np.empty(len(me.loop_triangles) * 3, np.int32)
            me.loop_triangles.foreach_get("vertices", T)
            T = T.reshape(-1, 3)
            q = np.einsum("sk,tkc->tsc", _COARSE, P[T])
            f, _ = outside(q.reshape(-1, 3))
            f = f.reshape(q.shape[:2])
            most, at = f.max(1), q[np.arange(len(T)), f.argmax(1)]
            # a long triangle can cross a groove between two of those points
            long = np.nonzero((most > -0.05) & (np.linalg.norm(P[T] - P[np.roll(T, 1, 1)], axis=2).max(1) > 0.03))[0]
            for i in np.array_split(long, len(long) // 1000 + 1):
                if len(i):
                    q = np.einsum("sk,tkc->tsc", _FINE, P[T[i]])
                    f = outside(q.reshape(-1, 3))[0].reshape(q.shape[:2])
                    more = f.max(1) > most[i]
                    at[i[more]] = q[np.arange(len(i)), f.argmax(1)][more]
                    most[i] = np.maximum(most[i], f.max(1))
            bad = most > -clear
            if not bad.any():
                break
            step = -outside(at[bad])[1](slice(None)) * (most[bad] + clear + 0.002)[:, None]
            move, reach = np.zeros_like(P), np.zeros(len(P))
            for k in range(3):                               # each vertex takes the largest push any of its triangles asks for
                v, d = T[bad][:, k], np.linalg.norm(step, axis=1)
                order = np.argsort(d)
                better = d[order] > reach[v[order]]
                move[v[order][better]], reach[v[order][better]] = step[order][better], d[order][better]
            P += move
        left = most.max() * 1000
        if left > 0.3:
            raise SystemExit(f"[rs5-dtm] {o.name} comes {left:.1f} mm through the bodywork")
    return objs


def draw_legends():
    """The cabin's printed and lit faces, drawn into a folder of their own: their materials' specs"""
    spec = importlib.util.spec_from_file_location("lc_tex", os.path.join(HERE, "lc_gt3_v2", "textures", "make_lc_gt3_textures.py"))
    tx = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tx)
    return CAB.draw(tempfile.mkdtemp(prefix="rs5-dtm-legends-"), tx)


def build_car(pal, W, opts):
    car = v1.new_obj("CAR", None)
    objs, parts, fit, moving = build_exterior(pal, opts)
    cabin = []
    if not opts.no_cabin:
        cabin = into_tub(trim(CAB.cockpit(v1, fit, pal), ratio=0.66))
    bpy.data.objects.remove(fit, do_unlink=True)
    for p in cabin:
        if p.type == "MESH" and not any(q.use_smooth for q in p.data.polygons):
            v1.shade_smooth(p, 35)
    loose = [p for p in parts + cabin if p.name.startswith(("REVLED", "MIRROR_", "BADGE_"))]
    # MIRROR_0 is the cabin's monitor; the doors' follow the porter's numbering
    for n, o in (("MIRROR_1", "MIRROR_R"), ("MIRROR_2", "MIRROR_L")):
        bpy.data.objects[o].name = n
    # the glass stays out of the body's join: v1.join welds nothing, but the shell's own normals must survive it
    body = v1.join([p for p in objs + parts + cabin if p not in loose], "BODY")
    body.data.uv_layers.active_index = 0                    # the join leaves none active, and add_uvs would start a new one
    body.data.uv_layers[0].active_render = True
    body.parent = car
    for p in loose:
        p.parent = body
        p.matrix_parent_inverse = body.matrix_world.inverted()
    for name, at in (("WING", (PARTS.WING_AXIS[0], 0.0, PARTS.WING_AXIS[1])), ("WIPER", PARTS.AT["wiper"])):
        o = moving[name]                                    # its origin on the axis it turns about
        p = Vector(KIT.to_bl(np.array([at]))[0])
        o.data.transform(Matrix.Translation(-p) @ o.matrix_world)
        o.matrix_world = Matrix.Translation(p)
        o.parent = body
        o.matrix_parent_inverse = body.matrix_world.inverted()
    arm_extras = CO.arms(v1, pal, body)
    steer, col = CAB.steering_wheel(v1, pal, trim=lambda o: trim(o, planar=1.0, ratio=0.7))
    steer.parent = car
    corners = W.build_wheels(v1, pal, car)
    CO.carriers(v1, pal)
    rig = {"BODY": body, "STEER": steer, **moving}
    rig.update({n: bpy.data.objects[n] for n in arm_extras})
    for c in corners:
        for n in (f"WHEEL_{c}_RIM", f"WHEEL_{c}_TYRE", f"HUB_{c}_caliper", f"HUB_{c}_carrier"):
            rig[n] = bpy.data.objects[n]
    v1.purge_unused_materials(rig.values())
    return car, rig, {"pivot": v1.to_gltf(v1.STEER_PIVOT), "columnAxis": v1.to_gltf(col)}, arm_extras


def ext_fx():
    """The game's extension effects (car-ext-fx-types.ts, version 1): the wing on the DRS signal, the brake lights, which
    have to flash for as long as the pedal is down [regs: art. 8.3], the rain light, and where the lamps shine from"""
    at = lambda p: v1.to_gltf(KIT.to_bl(np.array([p]))[0])
    drs = PARTS.WING
    led = dict(nodes=[], color=[1.0, 0.010, 0.007], offColor=[0, 0, 0], intensity=2.4)
    return dict(
        version=1,
        animations=[dict(id="drs", kind="wing", source="drs", durationS=drs["drs_open_s"],
                         procedural=dict(node="WING", axis=[-1, 0, 0], angleDeg=PARTS.DRS_DEG))],
        emissives=[dict(led, id="brake", source="brake", materials=[BRAKE_LED], blinkHz=BRAKE_FLASH_HZ),
                   dict(led, id="rain", source="rain_light", materials=[RAIN_LED])],
        lights=[dict(id="headlights", kind="headlight", source="headlights", position=at(PARTS.AT["lamp_front"]), mirrorX=True, color=[0.95, 0.97, 1.0], intensity=1.0, rangeM=280),
                dict(id="taillights", kind="brake", source="brake", position=at(PARTS.AT["lamp_rear"]), mirrorX=True, color=[1.0, 0.03, 0.02], intensity=1.0, rangeM=8)],
        windscreen=dict(glassNodes=[], glassMaterials=[], wiperNodes=["WIPER"], bladeCount=1, has3dWiperClip=False),
        extraSwitches=[])


VIEWS = {
    "nose": ((1.6, -4.2, 0.75), (0.25, -2.0, 0.42), 45),
    "tail": ((-1.5, 4.8, 0.95), (-0.2, 2.0, 0.55), 42),
    "flank": ((-4.6, -0.8, 0.6), (0, -0.1, 0.45), 50),
    "lamp": ((1.5, -3.2, 0.85), (0.62, -2.0, 0.52), 70),
    "high": ((3.6, -4.8, 3.4), (0, 0.05, 0.4), 40),
    "wheel": ((2.6, -2.9, 0.55), (0.88, -1.35, 0.34), 60),
    "rearwheel": ((2.9, 0.2, 0.50), (0.88, 1.30, 0.36), 50),
    "wing": ((2.2, 3.9, 1.65), (0.1, 2.2, 1.0), 45),
}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(prog="build_audi_rs5_dtm.py")
    ap.add_argument("--out", default=os.path.join(REPO, "public/cars/audi-rs5-dtm/model/audi-rs5-dtm.glb"))
    ap.add_argument("--renders", default=None, help="directory for studio stills")
    ap.add_argument("--views", default="front34,rear34,rearL34,side,front,rear,top,cockpit")
    ap.add_argument("--samples", type=int, default=32)
    ap.add_argument("--res", default="1600x900")
    ap.add_argument("--blend", default=None, help="also save the scene as a .blend")
    ap.add_argument("--livery", default=None, help="a square picture to use in place of the painted livery")
    ap.add_argument("--template", default=None, help="write the livery's empty layout here")
    ap.add_argument("--tex", type=int, default=4096, help="the livery picture's size")
    ap.add_argument("--grid", type=float, default=0.006, help="the shell's sampling step, metres")
    ap.add_argument("--no-badges", action="store_true", help="leave the four-ring badges off")
    ap.add_argument("--no-cabin", action="store_true", help="leave the cabin out (quicker, for looking at the outside)")
    opts = ap.parse_args(argv)

    W = configure()
    v1.reset()
    pal = palette()
    legends = draw_legends()
    car, rig, steer_info, arm_extras = build_car(pal, W, opts)
    specs = dict(SPECS, **legends)
    MAT.upgrade_materials(v1, pal, specs)
    # add_uvs clears a mesh's UVs before it maps the tiled materials: the livery's go back afterwards
    me = rig["BODY"].data
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers[0].data.foreach_get("uv", uv)
    MAT.add_uvs([car] + list(car.children_recursive), dict(MAT.SPECS, **specs))
    slot = next(i for i, m in enumerate(me.materials) if m.name == "carbody_livery")
    of = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("material_index", of)
    size = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("loop_total", size)
    keep = np.repeat(of == slot, size)
    new = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers[0].data.foreach_get("uv", new)
    me.uv_layers[0].data.foreach_set("uv", np.where(np.repeat(keep, 2), uv, new))
    bpy.context.view_layer.update()
    extras, dims = v1.car_extras(rig, steer_info)
    extras["revLeds"] = CK.rev_leds_table()
    eye = v1.to_gltf(CK.EYE)
    extras["cameras"]["cockpit"] = {"pos": eye, "pitchDeg": -4, "fov": 58}
    mirrors = v1.mirror_extras(car)
    extras["mirrors"] = [m["mirror"] for m in mirrors.values()]
    extras["extFx"] = ext_fx()
    v1.export_glb(opts.out, car)
    written = v1.patch_extras(opts.out, extras, {**mirrors, **arm_extras})
    need = ["CAR", "BODY", "STEER"] + [f"WHEEL_{c}{s}" for c in ("LF", "RF", "LR", "RR") for s in ("", "_RIM", "_TYRE")] + [f"HUB_{c}{s}" for c in ("LF", "RF", "LR", "RR") for s in ("", "_carrier")] + ["WING", "WIPER", *arm_extras]
    if not opts.no_cabin:
        need += ["MIRROR_0", "MIRROR_1", "MIRROR_2"] + [led["node"] for led in extras["revLeds"]["leds"]]
    missing = [n for n in need if n not in written["nodes"]]
    print(json.dumps({"out": opts.out, "dims": dims, "perObject": {n: v1.tri_count([o]) for n, o in rig.items()}, "triangles": written["triangles"],
                      "bytes": written["bytes"], "materials": written["materials"], "missing": missing}, indent=1))
    if missing:
        raise SystemExit(f"[rs5-dtm] missing nodes: {missing}")
    if opts.blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(opts.blend))
    if opts.renders:
        v1.studio(opts.samples)
        sc = bpy.context.scene
        sc.render.resolution_x, sc.render.resolution_y = (int(v) for v in opts.res.split("x"))
        v1.VIEWS.update(VIEWS)
        x, y, z = CK.EYE
        v1.VIEWS["cockpit"] = ((x, y, z), (x, y - 2.4, z - 0.16), 17)
        v1.render_views(opts.renders, views=opts.views.split(","), samples=opts.samples)


if __name__ == "__main__":
    main()
