"""
The LC-GT3's fixed cameras and the looks its shape is judged by: clay, zebra stripes, a quick material view, the same with its
lamps lit, and at night.

  Blender -b --threads 2 --python scripts/cars/lc_gt3_v3/studio.py -- --glb car.glb --out DIR
      [--look clay,zebra,material,lit,night,sun,day,low,dark] [--views front34,side,eye,...] [--size 1400 788] [--samples 16]

Eight cameras never move, so two builds of the car can be laid side by side (`--glb` also takes an older model). Clay is
one grey for the body and a darker one for trim; zebra paints the stripes of a light tunnel's reflection, so a break in
the surface shows as a kink in a stripe; zebra2 has the tunnel's tubes run across the car, for its two ends. Sun is a clear
afternoon, its light coming in through the glass, day the same with the sun on the car's left, low its last hour; dark is a night without lamps outside, so the cabin shows by its displays,
its lit legends and the lamp in the roof. All in Eevee; `--game` shows a picture through the game's own tone mapping, the one
to judge lamps and liveries by.

The cabin is judged from the game's own cockpit camera (CABIN): the driver's eye of src/lib/render/onboard-views.ts, its 58
degrees of vertical view, 4 degrees down, nothing drawn nearer than 12 cm.
"""
import argparse
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cockpit  # noqa: E402

# name: (eye, target, lens in mm on a 36 mm sensor). The car's nose is at -y, its left at +x, z up, metres
VIEWS = {
    "front34": ((3.05, -5.05, 0.78), (0.02, -0.42, 0.54), 52),
    "front": ((0.0, -8.6, 0.95), (0.0, 0.0, 0.60), 78),
    "side": ((9.6, 0.0, 0.95), (0.0, 0.0, 0.60), 62),
    "rear34": ((3.25, 5.15, 1.30), (0.02, 0.42, 0.56), 52),
    "rear": ((0.0, 8.6, 1.15), (0.0, 0.0, 0.60), 78),
    "top": ((0.0, 0.001, 11.0), (0.0, 0.0, 0.0), 70),
    "wheel": ((2.55, -2.45, 0.74), (0.86, -1.02, 0.44), 50),
    "nose": ((1.02, -4.25, 0.92), (0.16, -2.05, 0.46), 50),
}
# more angles for working on the car, not part of the fixed set
EXTRA = {
    "rear6": ((-1.0, 5.8, 0.90), (0.0, 1.3, 0.55), 17.5),                 # as the game shows it from behind: a follower's view, and the chase camera
    "chase": ((0.0, 4.50, 1.93), (0.0, 3.503, 1.853), 17.5),
    "louvre": ((0.55, -2.35, 1.75), (0.84, -1.33, 0.78), 110),
    "louvretop": ((0.84, -1.34, 4.0), (0.84, -1.33, 0.78), 190),
    "joint": ((1.9, -0.65, 0.62), (0.93, -0.47, 0.52), 160),
    "scoopfoot": ((2.0, 0.35, 0.60), (0.93, 0.80, 0.26), 130),
    "doorfoot": ((2.0, 0.35, 0.45), (0.93, 0.59, 0.23), 260),
    "front34hi": ((2.7, -4.6, 2.3), (0.0, -0.5, 0.5), 50),
    "rear34hi": ((2.7, 4.7, 2.4), (0.0, 0.5, 0.55), 50),
    "rwheel": ((2.7, 0.35, 0.85), (0.86, 1.30, 0.46), 50),
    "rwheelb": ((2.45, 3.0, 0.75), (0.75, 1.65, 0.45), 50),
    "tail": ((0.95, 4.4, 0.95), (0.16, 2.0, 0.55), 50),
    "bonnet": ((0.9, -3.3, 1.75), (0.15, -1.25, 0.70), 45),
    "gill": ((2.3, -0.1, 0.62), (0.85, -0.85, 0.42), 45),
    "deck": ((1.3, 3.4, 1.75), (0.1, 1.55, 0.85), 45),
    "under": ((1.8, -3.6, -1.6), (0.0, 0.0, 0.1), 32),
    "arch": ((2.6, 2.6, 1.0), (0.95, 1.45, 0.72), 130),
    "underwheel": ((1.7, -2.6, -0.9), (0.62, -1.3, 0.12), 60),
    "roof": ((2.4, -2.4, 2.0), (0.0, 0.2, 0.95), 50),
    "sill": ((2.6, 0.6, 0.45), (0.9, 0.0, 0.30), 40),
    "lamp": ((1.75, -3.35, 0.95), (0.74, -2.02, 0.56), 85),
    "mirror": ((1.9, -1.15, 1.10), (0.98, -0.30, 0.93), 85),
    "pipes": ((2.0, 0.15, 0.35), (0.92, 0.80, 0.15), 60),
    "apillar": ((1.9, -1.2, 1.35), (0.74, -0.35, 0.87), 160),
    "pillarfoot": ((1.9, -1.2, 1.35), (0.772, -0.361, 0.846), 700),
    "mirroredge": ((1.9, -1.15, 1.10), (0.965, -0.400, 0.957), 420),
    "haunch": ((2.2, 0.9, 2.0), (0.86, 1.5, 0.88), 90),
    "corner": ((2.3, 4.2, 1.35), (0.72, 2.08, 0.78), 110),
    "crest": ((1.45, 3.35, 1.42), (0.66, 2.17, 0.88), 230),
    "diffuser": ((0.50, 4.30, 0.24), (0.0, 1.95, 0.27), 50),
    "flank": ((1.50, -1.42, 0.66), (0.93, 0.70, 0.46), 32),
    "scoop": ((2.1, -0.55, 0.75), (0.93, 0.72, 0.46), 60),
    "duct": ((1.9, -3.5, 0.55), (0.84, -1.95, 0.32), 85),
    "ductfront": ((1.15, -3.6, 0.50), (0.86, -1.95, 0.35), 150),
    "lampin": ((0.95, -3.1, 0.62), (0.74, -2.05, 0.47), 120),
    "archend": ((2.2, -2.6, 0.62), (0.95, -1.78, 0.48), 200),
    "ovalend": ((0.95, -3.3, 0.62), (0.42, -2.12, 0.38), 110),
    "far": ((14.0, -100.0, 1.6), (0.0, -2.0, 0.6), 300),
    "stay": ((0.95, -2.75, 0.33), (0.455, -2.19, 0.155), 85),
    "archcorner": ((2.2, -2.6, 0.62), (0.97, -1.683, 0.490), 800),
    "mouth": ((0.75, -3.4, 0.36), (0.40, -2.10, 0.17), 75),
    "outlet": ((1.35, 3.35, 0.72), (0.86, 1.98, 0.66), 110),
    "strakes": ((1.05, 3.55, 0.20), (0.35, 2.05, 0.22), 70),
    "neckfoot": ((1.05, 2.70, 1.30), (0.405, 1.82, 0.92), 170),
    "endplate": ((2.35, 2.55, 1.25), (0.93, 2.18, 1.09), 110),
    "bay": ((0.25, 3.30, 0.80), (0.12, 1.95, 0.67), 95),
    "foot": ((2.0, 3.9, 0.50), (0.80, 2.10, 0.40), 85),
    "neck": ((1.7, 0.75, 1.35), (0.40, 1.95, 1.05), 85),
    "wheelF": ((3.6, -1.35, 0.42), (0.85, -1.35, 0.34), 89),
    "wheelF34": ((2.35, -2.45, 0.62), (0.88, -1.35, 0.33), 66),
    "wheelFback": ((-0.75, -2.35, 0.62), (0.80, -1.33, 0.34), 66),
    "wheelR": ((3.6, 1.35, 0.43), (0.845, 1.35, 0.3525), 86),
    "wheelR34": ((2.35, 0.25, 0.63), (0.88, 1.35, 0.34), 66),
    "wheelRback": ((-0.75, 2.35, 0.63), (0.80, 1.33, 0.35), 66),
    "nut": ((1.75, -1.75, 0.50), (0.93, -1.35, 0.34), 120),
    "nutR": ((1.75, 0.95, 0.52), (0.88, 1.35, 0.35), 120),
    "caliper": ((1.95, -1.55, 0.70), (0.80, -1.22, 0.42), 135),
    "driver": ((0.36, 0.42, 0.98), (0.36, -2.0, 0.80), 24),
    # the small hardware
    "pin": ((0.95, -2.65, 1.05), (0.44, -2.03, 0.58), 170),
    "switches": ((1.75, -0.95, 1.45), (0.76, -0.54, 0.84), 130),
    "fuel": ((1.65, 0.85, 1.55), (0.79, 1.30, 0.91), 150),
    "eyefront": ((0.25, -3.10, 0.42), (-0.235, -2.20, 0.19), 120),
    "eyerear": ((1.15, 3.05, 0.72), (0.625, 2.02, 0.44), 140),
    "air": ((-0.25, 3.10, 0.75), (-0.62, 2.02, 0.45), 140),
    "aerials": ((0.90, 1.70, 1.65), (0.0, 0.84, 1.23), 100),
    "rearlamp": ((1.15, 3.30, 0.95), (0.62, 2.05, 0.67), 120),
    "rainlight": ((0.45, 3.20, 0.80), (0.0, 2.12, 0.450), 130),
    "handle": ((2.3, 0.05, 1.05), (0.92, 0.500, 0.745), 170),
    "numberlamp": ((2.0, -0.20, 0.95), (0.91, 0.08, 0.80), 150),
    "marker": ((2.0, -1.20, 0.75), (0.98, -0.80, 0.62), 190),
    "dots": ((0.90, -1.00, 1.60), (0.38, -0.02, 1.13), 130),
    "wiper": ((1.20, -1.70, 1.45), (0.09, -0.42, 1.0), 80),
    "wiperfoot": ((0.50, -1.35, 1.15), (0.05, -0.66, 0.87), 140),
    "mirrorback": ((1.55, 0.55, 1.10), (0.99, -0.28, 0.93), 130),
    "roofvent": ((0.40, -0.75, 1.72), (0.0, 0.38, 1.235), 130),
    "quarterlight": ((2.1, 1.55, 1.25), (0.72, 0.82, 0.98), 120),
    "disc": ((2.10, -1.90, 0.50), (0.80, -1.35, 0.34), 90),
    # the engine bay, its bonnet off (--hide bonnet)
    "bayfront34": ((1.75, -3.55, 1.75), (0.0, -1.42, 0.55), 58),
    "bayabove": ((0.0, -1.44, 4.3), (0.0, -1.40, 0.5), 95),
    "bayleft": ((1.75, -1.35, 1.65), (0.05, -1.30, 0.55), 56),
    "bayright": ((-1.75, -1.35, 1.65), (-0.05, -1.30, 0.55), 56),
    "bayengine": ((-0.42, -0.62, 1.50), (0.15, -1.16, 0.50), 58),
    "baybank": ((-0.72, -0.98, 1.10), (-0.225, -1.085, 0.46), 66),
    "baydamper": ((0.30, -1.52, 1.46), (0.505, -1.318, 0.66), 80),
    "baytank": ((0.10, -1.16, 1.42), (-0.38, -1.07, 0.55), 70),
    "exit": ((0.62, -2.75, 1.42), (0.23, -1.56, 0.70), 90),
    # and from below
    "underfront": ((0.95, -3.70, -1.05), (0.10, -1.30, 0.06), 50),
    "underrear": ((1.35, 3.30, -0.95), (0.05, 0.95, 0.08), 48),
    "underjack": ((0.85, -0.35, -0.75), (0.42, -1.05, 0.06), 62),
    "frontlow": ((1.55, -4.60, 0.16), (0.35, -1.90, 0.16), 70),
    "rearlow": ((1.30, 4.70, 0.16), (0.10, 1.90, 0.20), 62),
    # for the paint
    "sideright": ((-9.6, 0.0, 0.95), (0.0, 0.0, 0.60), 62),
    "rear34right": ((-3.25, 5.15, 1.30), (-0.02, 0.42, 0.56), 52),
    "front34right": ((-3.05, -5.05, 0.78), (-0.02, -0.42, 0.54), 52),
    "doorclose": ((3.05, 0.04, 0.86), (0.93, 0.08, 0.53), 66),
    "doorright": ((-3.05, 0.04, 0.86), (-0.93, 0.08, 0.53), 66),
    "smalltext": ((1.80, -0.06, 0.70), (0.95, 0.08, 0.57), 95),
    "shutline": ((2.1, -0.95, 0.95), (0.95, -0.47, 0.60), 110),
    "banner": ((0.0, -3.6, 1.55), (0.0, -0.30, 1.02), 95),
    "weave05": ((0.35, -2.72, 0.42), (0.42, -2.28, 0.10), 50),
    "weave3": ((1.60, -4.85, 0.95), (0.42, -2.20, 0.16), 50),
    "weave10": ((4.2, -11.6, 1.5), (0.42, -2.20, 0.30), 90),
    "rear05": ((0.42, 2.66, 0.45), (0.36, 2.16, 0.33), 40),
    "rear3": ((1.25, 5.0, 0.80), (0.30, 2.15, 0.36), 50),
    "rear10": ((3.6, 11.8, 1.5), (0.0, 2.0, 0.50), 100),
}

DRIVER = tuple(cockpit.EYE)
# name: (eye, turn to the left, tilt up, vertical view, how far the steering wheel is turned to the left), in degrees
CABIN = {
    "eye": (DRIVER, 0, -4, 58, 0),
    "eye40": (DRIVER, 0, -4, 40, 0),                 # a player who sits close to a wide screen, or has three of them
    "eyeleft": (DRIVER, 62, -6, 58, 0),
    "eyeright": (DRIVER, -62, -6, 58, 0),
    "eyedown": (DRIVER, 0, -44, 58, 0),              # as far down as the look stick goes
    "eyeup": (DRIVER, 0, 26, 58, 0),
    "lock": (DRIVER, 0, -4, 58, 180),                # full lock: half a turn
    "lock90": (DRIVER, 0, -4, 58, 90),
    "dash": ((0.362, -0.170, 0.935), 0, -5, 58, 0),  # the game's dash view, 56 cm ahead of the eye
    "dashnext": ((0.362, -0.230, 0.995), 0, -5, 58, 0),    # from where the dash would fill a quarter of the picture
    "shoulder": ((0.162, 0.610, 1.165), 0, -9, 61, 0),
    "door": ((1.75, 0.02, 1.02), -97, -16, 46, 0),
    "door34": ((1.45, -0.62, 1.22), -128, -26, 50, 0),
    "passenger": ((-1.35, -0.25, 1.15), 110, -20, 52, 0),
}

# the cabin close up: (eye, target, vertical view, objects left out)
DETAILS = {
    "d_panel": ((0.180, 0.150, 0.900), (0.062, -0.040, 0.610), 46, ("STEER", "ROT_", "REVLED_WHEEL", "nets")),
    "d_dash": ((0.300, 0.300, 0.985), (0.215, -0.330, 0.800), 44, ("STEER", "ROT_", "REVLED_WHEEL")),
    "d_dashleft": ((0.420, 0.120, 0.960), (0.640, -0.360, 0.800), 40, ("STEER", "ROT_", "REVLED_WHEEL")),
    "d_seat": ((-0.300, -0.420, 1.080), (0.350, 0.470, 0.500), 44, ("windscreen", "STEER", "ROT_", "REVLED_WHEEL", "nets", "interior_dash", "MIRROR_0", "dash_display", "REVLED_COWL", "interior_switches")),
    "d_seatall": ((-0.250, -0.720, 1.020), (0.340, 0.400, 0.610), 46, ("windscreen", "STEER", "ROT_", "REVLED_WHEEL", "nets", "interior_dash", "MIRROR_0", "dash_display", "REVLED_COWL", "interior_switches", "interior_roof", "roof", "bonnet", "interior_cage", "WIPER", "cowl", "front_wing", "interior_pedals", "interior_kit")),
    "d_seatfoot": ((-0.020, -0.330, 0.720), (0.330, 0.040, 0.350), 40, ("STEER", "ROT_", "REVLED_WHEEL", "nets", "interior_dash", "MIRROR_0", "dash_display", "REVLED_COWL", "interior_switches")),
    "d_pedals": ((0.330, 0.020, 0.640), (0.345, -0.640, 0.230), 50, ("STEER", "ROT_", "REVLED_WHEEL", "interior_dash", "dash_display", "REVLED_COWL", "MIRROR_0")),
    "d_door": ((0.260, 0.180, 0.900), (0.860, 0.080, 0.560), 74, ("STEER", "ROT_", "REVLED_WHEEL")),
    "d_floor": ((0.020, 0.520, 1.020), (-0.420, -0.100, 0.150), 62, ("nets",)),
    "d_rear": ((-0.150, 0.560, 1.060), (0.050, 1.250, 0.830), 66, ("seat_shell", "interior_kit")),
    "d_behind": ((-0.560, 0.100, 0.900), (-0.050, 0.880, 0.480), 60, ("nets",)),
    "d_roof": ((0.120, 0.560, 0.640), (0.030, 0.430, 1.100), 66, ("seat_shell", "nets", "interior_kit")),
    "d_hatch": ((0.020, 0.330, 0.760), (0.020, 0.445, 1.130), 80, ("seat_shell", "nets")),
    "d_catch": ((0.362, 0.390, 0.965), (0.625, 0.060, 1.060), 26, ()),
    "d_drink": ((-0.330, 0.330, 0.900), (0.080, 0.720, 0.720), 58, ("nets",)),
    "d_lap": ((0.060, -0.060, 0.620), (0.150, 0.420, 0.260), 44, ("nets", "interior_switches")),
    "d_quarter": ((-0.100, 0.350, 1.000), (0.720, 0.850, 0.960), 40, ("seat_shell", "nets", "interior_kit", "interior_cage", "belts")),
    "d_foot": ((0.500, 0.130, 1.010), (0.690, -0.330, 0.870), 30, ()),
    "g_side": ((2.30, -0.55, 1.45), (0.25, 0.30, 0.72), 27, ()),
    "g_rear": ((1.15, 3.35, 1.75), (0.0, 1.10, 0.86), 24, ()),
}

# the steering wheel by itself: (eye, target) in its own frame (cockpit.WHEEL), and the lens
WHEEL_VIEWS = {
    "steer": ((0, 0.86, 0.006), (0, 0, 0.006), 90),
    "steer34": ((0.40, 0.62, 0.26), (0.0, -0.02, 0.004), 74),
    "steerback": ((-0.36, -0.60, 0.30), (0.0, -0.02, 0.0), 78),
    "steerback2": ((0.30, -0.52, -0.22), (0.02, -0.03, 0.0), 78),
    "steerclose": ((0.185, 0.21, 0.125), (0.088, 0.005, 0.045), 70),
    "steerlow": ((-0.11, 0.22, 0.045), (-0.045, 0.008, -0.030), 62),
    "steergrip": ((0.33, 0.12, 0.10), (0.115, -0.005, 0.02), 75),
    "steertop": ((0.05, 0.16, 0.36), (0.02, -0.02, 0.03), 60),
}
IN_THE_WAY = {"door": ("door", "side_glass", "DOOR_L", "mirror", "MIRROR_1"), "door34": ("door", "side_glass", "DOOR_L", "mirror", "MIRROR_1", "windscreen"),
              "passenger": ("door", "side_glass", "DOOR_R", "mirror", "MIRROR_2")}


def cabin_camera(name, nudge=0.0):
    """`nudge`: the head moved this far to the left"""
    cd = bpy.data.cameras.new("CAM_" + name)
    cam = bpy.data.objects.new("CAM_" + name, cd)
    bpy.context.scene.collection.objects.link(cam)
    if name in DETAILS:
        eye, target, fov, _out = DETAILS[name]
        cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
    else:
        eye, left, up, fov, _lock = CABIN[name]
        cam.rotation_euler = (math.radians(90 + up), 0.0, math.radians(180 + left))
    cam.location = Vector(eye) + Vector((nudge, 0, 0))
    cd.sensor_fit, cd.angle_y = "VERTICAL", math.radians(fov)
    cd.clip_start, cd.clip_end = 0.02 if name in DETAILS else 0.12, 90
    return cam


def turn_wheel(deg):
    """The steering wheel turned to the left about its column (its own y)"""
    for o in bpy.data.objects:
        if o.name == "STEER":
            if "rest" not in o:
                o["rest"] = [v for row in o.matrix_world for v in row]
            r = list(o["rest"])
            o.matrix_world = Matrix([r[i:i + 4] for i in range(0, 16, 4)]) @ Matrix.Rotation(math.radians(deg), 4, "Y")


def cabin_scene(name, look):
    """For a view from inside: light enough to see by, clear glass, a road with white edges. Returns what puts it back"""
    scene, clay = bpy.context.scene, look == "clay"
    undo = []
    out_of_it = DETAILS[name][3] if name in DETAILS else IN_THE_WAY.get(name, ())
    for o in bpy.data.objects:
        if any(k in o.name for k in out_of_it) and not o.hide_render:
            o.hide_render = True
            undo.append(lambda o=o: setattr(o, "hide_render", False))
    glass = bpy.data.materials.get("clay_glass")
    if glass:
        glass.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.06
        glass.surface_render_method = "BLENDED"
        undo.append(lambda: setattr(glass.node_tree.nodes["Principled BSDF"].inputs["Alpha"], "default_value", 1.0))
        undo.append(lambda: setattr(glass, "surface_render_method", "DITHERED"))
    for m in bpy.data.materials:                    # what faces away isn't drawn in the game either
        if m.name.startswith("clay") and not m.use_backface_culling:
            m.use_backface_culling = True
            undo.append(lambda m=m: setattr(m, "use_backface_culling", False))
    bg = scene.world.node_tree.nodes["Background"].inputs[1]
    before, exposure = bg.default_value, scene.view_settings.exposure
    if clay and not name.startswith("g_"):
        bg.default_value, scene.view_settings.exposure = 0.9, exposure + 0.7
    elif look == "material" and not name.startswith("g_"):            # daylight through the windscreen and the door's window, and not much from all round
        bg.default_value, scene.view_settings.exposure = 0.42, exposure + 1.0
        for at, to, size, power in (((0.5, -2.6, 2.7), (0.1, 0.0, 0.4), (2.6, 1.6), 190), ((2.9, 0.2, 2.0), (0.1, 0.0, 0.4), (1.8, 1.2), 90)):
            sky = area("sky", at, to, size, power)
            undo.append(lambda sky=sky: bpy.data.objects.remove(sky, do_unlink=True))
        for m in bpy.data.materials:
            if "glass_window" in m.name and hasattr(m, "use_transparent_shadow"):
                m.use_transparent_shadow = True
    undo.append(rear_picture())
    undo += [lambda: setattr(bg, "default_value", before), lambda: setattr(scene.view_settings, "exposure", exposure)]
    for led in ("lc_rev_led_green", "lc_rev_led_yellow"):           # the engine at three quarters of its range
        m = bpy.data.materials.get(led)
        if m:
            m.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (0.02, 1, 0.09, 1) if "green" in led else (1, 0.6, 0.02, 1)
            m.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 2.5
    me = bpy.data.meshes.new("road")
    V, T = [], []
    for x in (-5.0, 5.0):
        k = len(V)
        V += [(x - 0.08, -80, 0.003), (x + 0.08, -80, 0.003), (x + 0.08, 4, 0.003), (x - 0.08, 4, 0.003)]
        T.append((k, k + 1, k + 2, k + 3))
    me.from_pydata(V, [], T)
    road = bpy.data.objects.new("road", me)
    m = bpy.data.materials.new("road")
    m.use_nodes = True
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.9, 0.9, 0.9, 1)
    me.materials.append(m)
    scene.collection.objects.link(road)
    undo.append(lambda: bpy.data.objects.remove(road, do_unlink=True))
    turn_wheel(CABIN[name][4] if name in CABIN else 0)
    undo.append(lambda: turn_wheel(0))
    return lambda: [u() for u in undo]


def rear_picture():
    """What the game shows on the rear camera's screen, near enough: a road with white edges under a pale sky. A mirror there would
    show the studio, and bits of the car in front of it. Returns what puts it back"""
    screen = bpy.data.objects.get("MIRROR_0")
    if not screen:
        return lambda: None
    m = bpy.data.materials.new("rear_picture")
    m.use_nodes = True
    w, h = 320, 160
    x, y = np.meshgrid((np.arange(w) + 0.5) / w * 2 - 1, (np.arange(h) + 0.5) / h)
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = np.array((0.62, 0.70, 0.78)) + (y[..., None] - 0.6) * np.array((-0.30, -0.18, -0.06))
    ground = y < 0.58
    depth = np.clip(0.58 - y, 1e-3, 1)
    side = np.abs(x) / depth
    px[ground, :3] = np.where((side < 1.55)[..., None], (0.27, 0.275, 0.285), (0.22, 0.31, 0.17))[ground]
    px[ground & (np.abs(side - 1.45) < 0.07), :3] = 0.80
    img = bpy.data.images.new("rear_picture", w, h)
    img.pixels.foreach_set(px.ravel())
    new, link, b = m.node_tree.nodes.new, m.node_tree.links.new, m.node_tree.nodes["Principled BSDF"]
    where, sep, uv, t = new("ShaderNodeTexCoord"), new("ShaderNodeSeparateXYZ"), new("ShaderNodeCombineXYZ"), new("ShaderNodeTexImage")
    t.image, t.extension = img, "EXTEND"
    link(where.outputs["Generated"], sep.inputs[0])
    link(sep.outputs["X"], uv.inputs[0])
    link(sep.outputs["Z"], uv.inputs[1])
    link(uv.outputs[0], t.inputs[0])
    b.inputs["Base Color"].default_value, b.inputs["Roughness"].default_value = (0.004, 0.004, 0.005, 1), 0.25
    link(t.outputs["Color"], b.inputs["Emission Color"])
    b.inputs["Emission Strength"].default_value = 0.55
    slot = screen.material_slots[0]
    before = slot.material
    slot.material = m
    return lambda: setattr(slot, "material", before)


def camera(name, nudge=0.0):
    if name in CABIN or name in DETAILS:
        return cabin_camera(name, nudge)
    if name in WHEEL_VIEWS:
        eye, target, lens = WHEEL_VIEWS[name]
        eye, target = cockpit.on_wheel(eye), cockpit.on_wheel(target)
    else:
        eye, target, lens = {**VIEWS, **EXTRA}[name]
    cd = bpy.data.cameras.new("CAM_" + name)
    cam = bpy.data.objects.new("CAM_" + name, cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = eye
    d = Vector(target) - Vector(eye)
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    if name == "top":
        cam.rotation_euler = (0.0, 0.0, math.radians(-90))   # nose to the left
    cd.lens = lens
    cd.clip_start, cd.clip_end = 0.02, 160
    return cam


def look_zebra(scene, across=False):
    """Stripes painted by what the surface reflects: a tunnel of light tubes running along the car, dark between them.
    Where the surface runs on, so do the stripes; a crease breaks them, a flat spot swells them. `across`: the
    tubes run from side to side instead, which is the one to judge the nose and the tail by (seen end on, the first set's
    stripes all meet where the reflection points along the car, on any shape)"""
    eevee(scene, 8)
    world(scene, 0.5, 0.0)
    m = bpy.data.materials.new("zebra")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    N = nt.nodes.new
    geo, refl, sep = N("ShaderNodeNewGeometry"), N("ShaderNodeVectorMath"), N("ShaderNodeSeparateXYZ")
    refl.operation = "REFLECT"
    neg = N("ShaderNodeVectorMath")
    neg.operation = "SCALE"
    neg.inputs["Scale"].default_value = -1.0
    ang, mul, sin, ramp = N("ShaderNodeMath"), N("ShaderNodeMath"), N("ShaderNodeMath"), N("ShaderNodeValToRGB")
    ang.operation, mul.operation, sin.operation = "ARCTAN2", "MULTIPLY_ADD", "SINE"
    mul.inputs[1].default_value = 14.0
    mul.inputs[2].default_value = 0.5
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.46, 0.54
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = (0.012, 0.012, 0.015, 1), (0.85, 0.85, 0.85, 1)
    half = N("ShaderNodeMath")
    half.operation = "MULTIPLY_ADD"
    half.inputs[1].default_value = half.inputs[2].default_value = 0.5
    em, out = N("ShaderNodeEmission"), N("ShaderNodeOutputMaterial")
    L = nt.links.new
    L(geo.outputs["Incoming"], neg.inputs[0])
    L(neg.outputs[0], refl.inputs[0])
    L(geo.outputs["Normal"], refl.inputs[1])
    L(refl.outputs[0], sep.inputs[0])
    L(sep.outputs["Z"], ang.inputs[0])
    L(sep.outputs["Y" if across else "X"], ang.inputs[1])
    L(ang.outputs[0], mul.inputs[0])
    L(mul.outputs[0], sin.inputs[0])
    L(sin.outputs[0], half.inputs[0])
    L(half.outputs[0], ramp.inputs[0])
    L(ramp.outputs[0], em.inputs[0])
    L(em.outputs[0], out.inputs[0])
    swap_materials(lambda n: m)
    scene.view_settings.view_transform = "Standard"


def swap_materials(pick):
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        if not o.material_slots:
            o.data.materials.append(pick(""))
        for s in o.material_slots:
            if s.link == "DATA":
                name = s.material.name if s.material else ""
                o["mat_" + str(s.slot_index)] = name
                s.link = "OBJECT"
            s.material = pick(o.get("mat_" + str(s.slot_index), "").lower())


def eevee(scene, samples):
    names = {e.identifier for e in scene.render.bl_rna.properties["engine"].enum_items}
    scene.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in names else "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = samples


def world(scene, grey, strength):
    w = bpy.data.worlds.new("studio")
    w.use_nodes = True
    w.color = (grey,) * 3
    bg = w.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.62, 0.64, 0.68, 1)
        bg.inputs[1].default_value = strength
    scene.world = w


def area(name, loc, target, size, power):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size, ld.size_y = size
    ld.energy = power
    o = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return o


def look_lit(scene, samples, clay, night=False):
    """The studio's lights. `night`: next to none of them, so the car shows by its own lamps"""
    eevee(scene, samples)
    ev = scene.eevee
    # (with its usual few rays Eevee leaves grain on plain surfaces, as if the paint had it)
    for k, v in dict(use_raytracing=not clay, use_shadows=True, use_fast_gi=True, fast_gi_ray_count=8, fast_gi_step_count=16, fast_gi_resolution="1",
                     shadow_ray_count=4, shadow_step_count=16).items():
        if hasattr(ev, k):
            setattr(ev, k, v)
    if clay and hasattr(ev, "use_raytracing"):
        ev.use_raytracing = True     # (the horizon scan gives the contact shadows a clay view needs)
    world(scene, 0.4, 0.30 if clay else 0.035 if night else 0.42)
    me = bpy.data.meshes.new("floor")
    me.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)])
    fl = bpy.data.objects.new("floor", me)
    scene.collection.objects.link(fl)
    fm = bpy.data.materials.new("floor")
    fm.use_nodes = True
    b = fm.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (0.23, 0.235, 0.245, 1)
    b.inputs["Roughness"].default_value = 0.55
    me.materials.append(fm)
    dim = 0.07 if night else 1.0
    area("top", (0, 0.4, 5.2), (0, 0, 0), (2.2, 6.5), 210 if clay else 330 * dim)
    area("key", (5.5, -5.0, 3.6), (0, -0.4, 0.5), (3.0, 2.2), 240 if clay else 330 * dim)
    area("rim", (-5.8, 3.4, 2.8), (0, 0.4, 0.6), (3.0, 1.6), 200 * dim)
    area("back", (4.6, 5.8, 2.6), (0, 1.0, 0.6), (2.6, 1.6), 170 * dim)
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.0 if clay else 0.35
    if clay:
        def flat(name, rgb, rough):
            m = bpy.data.materials.new(name)
            m.use_nodes = True
            b = m.node_tree.nodes["Principled BSDF"]
            b.inputs["Base Color"].default_value = (*rgb, 1)
            b.inputs["Roughness"].default_value = rough
            return m
        cm, glass, dark = flat("clay", (0.42, 0.41, 0.395), 0.38), flat("clay_glass", (0.05, 0.055, 0.062), 0.1), flat("clay_dark", (0.12, 0.12, 0.123), 0.5)
        half, soft = flat("clay_half", (0.235, 0.232, 0.225), 0.45), flat("clay_soft", (0.075, 0.075, 0.078), 0.8)
        mesh, clear = flat("clay_mesh", (0.12, 0.12, 0.123), 0.5), flat("clay_clear", (0.05, 0.055, 0.062), 0.05)
        clear.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.14
        clear.surface_render_method = "BLENDED"
        honeycomb = bpy.data.images.get("honeycomb")
        if honeycomb:
            t, cut = mesh.node_tree.nodes.new("ShaderNodeTexImage"), mesh.node_tree.nodes.new("ShaderNodeMath")
            t.image = honeycomb
            cut.operation = "GREATER_THAN"
            mesh.node_tree.links.new(t.outputs["Alpha"], cut.inputs[0])
            mesh.node_tree.links.new(cut.outputs[0], mesh.node_tree.nodes["Principled BSDF"].inputs["Alpha"])
        # one grey for the body, a darker one for whatever is trim, tyre or mesh, so the shapes still read apart
        lit = {m.name.lower(): m for m in bpy.data.materials if "DISPLAY" in m.name or "lcd_page" in m.name or "rev_led" in m.name}
        tones = [(mesh, ("mesh_sheet",)), (soft, ("flock", "foam", "cloth", "suede", "nylon", "cable")), (cm, ("cage", "mirror", "alloy_bare")), (clear, ("lamp_cover",)), (glass, ("glass", "lens")), (half, ("interior", "twill", "anodised", "steer_print", "belt")),
                 (dark, ("tyre", "carbon", "trim", "grille", "rim_alloy", "seat", "grip", "liner", "steel"))]
        swap_materials(lambda n: lit[n] if n in lit else next((m for m, names in tones if any(k in n for k in names)), cm))
        fl.material_slots[0].material = fm
    return fl


JOBS = {"head": ("headlight", (0.86, 0.93, 1.0), 9.0), "tail": ("taillight", (1.0, 0.004, 0.002), 0.5), "marker": ("side_marker", (1.0, 0.36, 0.04), 5.0),
        "brake": ("brakelight", (1.0, 0.004, 0.002), 1.05), "hazard": ("hazard", (1.0, 0.26, 0.01), 3.0), "rain": ("rain_light", (1.0, 0.004, 0.002), 1.05)}


def lamps(on):
    """The car's lamps the way the game lights them, by their materials' names; `on`: the jobs that are lit"""
    for m in bpy.data.materials:
        for job, (key, colour, power) in JOBS.items():
            if key in m.name.lower() and m.node_tree:
                b = m.node_tree.nodes["Principled BSDF"]
                for k in list(b.inputs["Emission Color"].links) + list(b.inputs["Emission Strength"].links):
                    m.node_tree.links.remove(k)
                b.inputs["Emission Color"].default_value = (*colour, 1)
                b.inputs["Emission Strength"].default_value = power if job in on else 0.0


def look_sun(scene, samples):
    """A clear afternoon: the sun ahead and to the right, so that it comes in through the windscreen; a pale sky, a grey road that
    throws light back up"""
    look_lit(scene, samples, False)
    for name in ("top", "key", "rim", "back"):
        bpy.data.objects[name].hide_render = True
    nt = scene.world.node_tree
    where, sep, ramp = (nt.nodes.new(k) for k in ("ShaderNodeTexCoord", "ShaderNodeSeparateXYZ", "ShaderNodeValToRGB"))
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = (0.70, 0.78, 0.86, 1), (0.13, 0.27, 0.58, 1)
    middle = ramp.color_ramp.elements.new(0.22)
    middle.color = (0.36, 0.53, 0.80, 1)
    nt.links.new(where.outputs["Generated"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], nt.nodes["Background"].inputs[0])
    nt.nodes["Background"].inputs[1].default_value = 0.75
    ld = bpy.data.lights.new("sun", "SUN")
    ld.energy, ld.angle, ld.color = 5.0, math.radians(0.6), (1.0, 0.94, 0.85)
    o = bpy.data.objects.new("sun", ld)
    scene.collection.objects.link(o)
    o.rotation_euler = Vector((0.42, 0.62, -0.74)).to_track_quat("-Z", "Y").to_euler()
    for m in bpy.data.materials:                                 # clear glass lets the sun in
        if any(k in m.name for k in ("glass_window", "lens")) and hasattr(m, "use_transparent_shadow"):
            m.use_transparent_shadow = True
    scene.view_settings.exposure = 0.55


def look_day(scene, samples):
    """The same clear sky with the sun high over the car's front left: for liveries, whose colours the studio's big lamps would wash out"""
    look_sun(scene, samples)
    bpy.data.objects["sun"].rotation_euler = Vector((-0.66, 0.36, -0.66)).to_track_quat("-Z", "Y").to_euler()


def look_low(scene, samples):
    """The last hour of the day: a low, warm sun from ahead and to the left, long shadows, and a pale band along the horizon"""
    look_sun(scene, samples)
    sun = bpy.data.objects["sun"]
    sun.rotation_euler = Vector((-0.80, 0.52, -0.20)).to_track_quat("-Z", "Y").to_euler()
    sun.data.energy, sun.data.color = 4.6, (1.0, 0.72, 0.46)
    ramp = next(n for n in scene.world.node_tree.nodes if n.bl_idname == "ShaderNodeValToRGB").color_ramp
    for e, c in zip(ramp.elements, ((0.98, 0.72, 0.50, 1), (0.52, 0.56, 0.68, 1), (0.13, 0.20, 0.40, 1))):
        e.color = c
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.55


def shaded():
    """Points that carry a shade of grey darken their colour with it, as the game does; Blender's importer leaves them out"""
    made = {}
    for o in bpy.data.objects:
        if o.type == "MESH" and o.data.color_attributes:
            for s in o.material_slots:
                if s.material.name not in made:
                    m = made[s.material.name] = s.material.copy()
                    b, t = m.node_tree.nodes["Principled BSDF"], m.node_tree
                    mix, att = t.nodes.new("ShaderNodeMix"), t.nodes.new("ShaderNodeVertexColor")
                    mix.data_type, mix.blend_type, att.layer_name = "RGBA", "MULTIPLY", o.data.color_attributes[0].name
                    mix.inputs[0].default_value = 1.0
                    at = b.inputs["Base Color"]
                    if at.links:
                        t.links.new(at.links[0].from_socket, mix.inputs[6])
                    else:
                        mix.inputs[6].default_value = at.default_value
                    t.links.new(att.outputs["Color"], mix.inputs[7])
                    t.links.new(mix.outputs[2], at)
                s.material = made[s.material.name]


def wear(path):
    """Puts a livery on the car: its colour picture, and beside it the one with its shine (lacquer red, roughness green, metal blue)"""
    m = bpy.data.materials["body_paint_primary"]
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    for socket in ("Base Color", "Coat Weight", "Roughness", "Metallic"):
        for k in list(b.inputs[socket].links):
            nt.links.remove(k)
    uv = nt.nodes.new("ShaderNodeUVMap")
    uv.uv_map = "UVMap"
    colour = nt.nodes.new("ShaderNodeTexImage")
    colour.image = bpy.data.images.load(os.path.abspath(path))
    nt.links.new(uv.outputs[0], colour.inputs[0])
    nt.links.new(colour.outputs["Color"], b.inputs["Base Color"])
    finish = path.rsplit(".", 1)[0] + "_finish.webp"
    if os.path.exists(finish):
        shine, sep = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeSeparateColor")
        shine.image = bpy.data.images.load(os.path.abspath(finish))
        shine.image.colorspace_settings.name = "Non-Color"
        nt.links.new(uv.outputs[0], shine.inputs[0])
        nt.links.new(shine.outputs["Color"], sep.inputs[0])
        for k, socket in enumerate(("Coat Weight", "Roughness", "Metallic")):
            nt.links.new(sep.outputs[k], b.inputs[socket])


def look_dark(scene, samples):
    """Night on an unlit road: the displays, the lit legends and the lamp in the roof"""
    look_lit(scene, samples, False, True)
    for name in ("top", "key", "rim", "back"):
        bpy.data.objects[name].hide_render = True
    bg = scene.world.node_tree.nodes["Background"]
    bg.inputs[0].default_value, bg.inputs[1].default_value = (0.35, 0.45, 0.80, 1), 0.014
    lamp = area("lamp", (0.110, 0.207, 1.085), (0.200, 0.100, 0.0), (0.055, 0.020), 3.0)
    lamp.data.color = (1.0, 0.86, 0.66)
    for name, at, to, size, power in (("page", (0.370, -0.010, 0.800), (0.362, 0.390, 0.965), (0.075, 0.045), 0.10), ("dash", (0.365, -0.300, 0.840), (0.362, 0.390, 0.965), (0.085, 0.055), 0.10)):
        o = area(name + " light", at, to, size, power)          # what the two displays throw back at the driver
        o.data.color = (0.75, 0.85, 1.0)
    scene.view_settings.exposure = 1.3


def as_in_game(scene, path, look):
    """Renders to `path` through the game's own tone mapping"""
    import game_tone
    r = scene.render
    r.image_settings.file_format, r.image_settings.color_depth, r.filepath = "OPEN_EXR", "16", path[:-4] + ".exr"
    bpy.ops.render.render(write_still=True)
    raw = bpy.data.images.load(r.filepath)
    w, h = raw.size
    px = np.empty(w * h * 4, np.float32)
    raw.pixels.foreach_get(px)
    os.remove(r.filepath)
    bpy.data.images.remove(raw)
    px = px.reshape(h, w, 4)
    px[..., :3] = game_tone.screen(px[..., :3] * 2 ** (scene.view_settings.exposure + GAME_EXPOSURE.get(look, 0.5)))
    px[..., 3] = 1
    done = bpy.data.images.new("done", w, h)
    done.pixels.foreach_set(px.ravel())
    done.filepath_raw, done.file_format = path, "JPEG"
    done.save(quality=92)
    bpy.data.images.remove(done)
    r.image_settings.file_format = "JPEG"


GAME_EXPOSURE = {"sun": -0.10, "day": -0.25, "low": 0.10}        # (0.5 otherwise) white paint then comes out as it does on a clear day in the game


def render(out, look, views, size, samples, tag="", nudges=(0.0,), cycles=False, lit=("head", "tail", "marker"), game=False):
    scene = bpy.context.scene
    before = set(bpy.data.objects)
    lamps(lit if look in ("night", "dark", "lit") else ())
    if look.startswith("zebra"):
        look_zebra(scene, look == "zebra2")
    elif look == "sun":
        look_sun(scene, samples)
    elif look == "day":
        look_day(scene, samples)
    elif look == "low":
        look_low(scene, samples)
    elif look == "dark":
        look_dark(scene, samples)
    else:
        look_lit(scene, samples, look == "clay", look == "night")
    r = scene.render
    if cycles:                                       # slow, but it traces real shadows: to tell the mesh from the renderer
        r.engine = "CYCLES"
        scene.cycles.device, scene.cycles.samples, scene.cycles.use_denoising = "CPU", samples, True
        tag += "traced_"
    r.resolution_x, r.resolution_y, r.resolution_percentage = size[0], size[1], 100
    r.image_settings.file_format = "JPEG"
    r.image_settings.quality = 90
    r.threads_mode, r.threads = "FIXED", 2
    os.makedirs(out, exist_ok=True)
    for v, (i, nudge) in ((v, q) for v in views for q in enumerate(nudges)):
        cam = camera(v, nudge)
        scene.camera = cam
        for o in bpy.data.objects:
            if o.name.startswith("floor") and len(o.data.vertices) == 4:
                o.hide_render = v.startswith("under")
        r.filepath = os.path.join(out, f"{tag}{look}_{v}{'_' + str(i) if len(nudges) > 1 else ''}.jpg")
        put_back = cabin_scene(v, look) if (v in CABIN or v in DETAILS) and not look.startswith("zebra") else None
        if game:
            as_in_game(scene, r.filepath, look)
        else:
            bpy.ops.render.render(write_still=True)
        if put_back:
            put_back()
        print("rendered", r.filepath, flush=True)
    for o in set(bpy.data.objects) - before:
        bpy.data.objects.remove(o, do_unlink=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--look", default="clay,zebra")
    ap.add_argument("--views", default=",".join(VIEWS))
    ap.add_argument("--size", type=int, nargs=2, default=(1400, 788))
    ap.add_argument("--samples", type=int, default=16)
    ap.add_argument("--tag", default="")
    ap.add_argument("--nudges", type=float, nargs="*", default=(0.0,), help="more than one picture of each view, the head moved this many metres to the left")
    ap.add_argument("--only", default="", help="show just the objects whose name contains one of these (comma separated)")
    ap.add_argument("--hide", default="", help="hide objects whose name contains one of these (comma separated)")
    ap.add_argument("--also", help="a second model, shown with the first; its objects take the place of the first's that have the same name")
    ap.add_argument("--paint", type=float, nargs=3, help="the paint's colour (linear), to see the shape by more than white")
    ap.add_argument("--livery", help="a livery's colour picture (its NAME_finish.webp beside it is used too)")
    ap.add_argument("--lamps", default="head,tail,marker", help="which lamps burn in the looks lit and night (" + ", ".join(JOBS) + ")")
    ap.add_argument("--traced", action="store_true", help="trace the light instead of Eevee's shadow maps")
    ap.add_argument("--game", action="store_true", help="the game's own tone mapping instead of Blender's")
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a.glb)
    if a.also:
        first = {o.name: o for o in bpy.data.objects if o.type == "MESH"}
        bpy.ops.import_scene.gltf(filepath=a.also)
        for o in list(bpy.data.objects):
            if o.type == "MESH" and o.name not in first and o.name.rsplit(".", 1)[0] in first:
                first[o.name.rsplit(".", 1)[0]].hide_render = True
    shaded()
    for o in list(bpy.data.objects):
        if o.name.startswith("BELTS_WORN"):                 # (they go round a driver, whom only the game has)
            o.hide_render = True
        if any(h and h in o.name for h in a.hide.split(",")) or (a.only and not any(h in o.name for h in a.only.split(","))):
            o.hide_render = True
    if a.paint:
        for m in bpy.data.materials:
            if m.name.startswith("body_paint"):
                b = m.node_tree.nodes["Principled BSDF"]
                for k in list(b.inputs["Base Color"].links):
                    m.node_tree.links.remove(k)
                b.inputs["Base Color"].default_value = (*a.paint, 1)
    if a.livery:
        wear(a.livery)
    for look in sorted(a.look.split(","), key=["material", "lit", "night", "sun", "day", "low", "dark", "clay", "zebra", "zebra2"].index):   # material first: the others swap them
        render(a.out, look, a.views.split(","), a.size, a.samples, a.tag, a.nudges, a.traced, a.lamps.split(","), a.game)


if __name__ == "__main__":
    main()
