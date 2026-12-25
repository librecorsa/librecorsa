"""The LC-GT3 v3's materials, by the names the game's shaders look for (src/lib/render/ported-car-materials.ts)."""
import math

import bpy
import numpy as np

import bay_print
import cabin_print
import exterior_print
import paint_look
import screens
import trim_sheet
import tyres
import wheel_print

# name: colour (linear), metallic, roughness, and what else
TABLE = {
    "body_paint_primary": dict(rgb=(1.0, 1.0, 1.0), rough=0.30, coat=1.0, look=paint_look.dress),
    "carbon_fibre": dict(rgb=(0.02, 0.02, 0.02), rough=0.42, coat=0.25, coat_rough=0.16, pictures=wheel_print.carbon_outside),
    "trim_black_satin": dict(rgb=(0.036, 0.036, 0.039), rough=0.55),
    "liner_black": dict(rgb=(0.008, 0.008, 0.009), rough=0.9),
    "grille_mesh_sheet": dict(rgb=(0.02, 0.02, 0.022), rough=0.6, honeycomb=True),
    "exterior_details": dict(rgb=(0.02, 0.02, 0.02), rough=0.5, pictures=exterior_print.pictures),
    "bay_details": dict(rgb=(0.02, 0.02, 0.02), rough=0.5, pictures=bay_print.pictures),
    "glass_window_tint": dict(rgb=(0.03, 0.035, 0.04), rough=0.03, alpha=0.45),
    "glass_window_clear": dict(rgb=(0.03, 0.036, 0.04), rough=0.03, alpha=0.10),
    # the lamps: the game lights whatever has "headlight" in its name, so only what gives light may be called that
    "lamp_cover_glass": dict(rgb=(0.02, 0.022, 0.025), rough=0.03, alpha=0.16),
    "lc_headlight_ring": dict(rgb=(0.62, 0.65, 0.68), rough=0.28, coat=1.0),
    "lc_headlight_lens": dict(rgb=(0.13, 0.15, 0.17), rough=0.04, coat=1.0),
    "lc_taillight_ring": dict(rgb=(0.46, 0.010, 0.008), rough=0.16, coat=1.0, glow=True),
    "lc_brakelight_blocks": dict(rgb=(0.30, 0.007, 0.006), rough=0.14, coat=1.0, glow=True),
    "lc_hazard_ends": dict(rgb=(0.60, 0.19, 0.010), rough=0.14, coat=1.0),
    "lc_rain_light_lens": dict(rgb=(0.20, 0.006, 0.005), rough=0.12, coat=1.0),
    "lc_side_marker": dict(rgb=(0.62, 0.20, 0.010), rough=0.15, coat=1.0),
    "alloy_bare": dict(rgb=(0.55, 0.55, 0.56), metallic=1.0, rough=0.35),
    "steel_dark": dict(rgb=(0.12, 0.12, 0.125), metallic=1.0, rough=0.4),
    "mirror_glass": dict(rgb=(0.8, 0.8, 0.8), metallic=1.0, rough=0.02),
    "tyre_rubber": dict(rgb=(0.02, 0.02, 0.021), rough=0.86, pictures=tyres.pictures),
    "rim_alloy_black": dict(rgb=(0.045, 0.047, 0.051), metallic=0.9, rough=0.34, coat=0.25),
    "hub_nut_alloy": dict(rgb=(0.36, 0.035, 0.022), metallic=1.0, rough=0.30),
    "brake_disc_iron": dict(rgb=(0.42, 0.41, 0.40), metallic=0.75, rough=0.36, pictures=exterior_print.disc),
    "brake_caliper_teal": dict(rgb=(0.004, 0.17, 0.195), metallic=0.15, rough=0.32, coat=0.5),
    # the steering wheel and the cabin
    "steer_print": dict(rgb=(0.02, 0.02, 0.02), rough=0.5, pictures=wheel_print.wheel),
    "grip_suede": dict(rgb=(0.02, 0.02, 0.02), rough=0.93, pictures=wheel_print.suede),
    "alloy_anodised": dict(rgb=(0.030, 0.031, 0.034), metallic=0.85, rough=0.42),
    "interior_carbon": dict(rgb=(0.02, 0.02, 0.02), rough=0.44, coat=0.1, pictures=wheel_print.carbon),
    "interior_flock": dict(rgb=(0.0075, 0.0075, 0.0080), rough=0.97, pictures=wheel_print.flock),
    "interior_cage": dict(rgb=trim_sheet.CAGE_GREY, rough=0.42, coat=0.2),
    "interior_details": dict(rgb=(0.02, 0.02, 0.02), rough=0.5, pictures=trim_sheet.pictures),
    "interior_print": dict(rgb=(0.02, 0.02, 0.02), rough=0.5, pictures=cabin_print.pictures),
    "seat_cloth": dict(rgb=(0.016, 0.016, 0.018), rough=0.95, pictures=wheel_print.knit),
    "lc_rev_led_green": dict(rgb=(0.010, 0.040, 0.016), rough=0.25),
    "lc_rev_led_yellow": dict(rgb=(0.050, 0.036, 0.006), rough=0.25),
    "lc_rev_led_red": dict(rgb=(0.050, 0.008, 0.008), rough=0.25),
    "lc_rev_led_shift": dict(rgb=(0.008, 0.016, 0.060), rough=0.25),
    "INT_DISPLAY": dict(rgb=(0.004, 0.004, 0.005), rough=0.2, page=screens.wheel),
    "dash_lcd_page": dict(rgb=(0.004, 0.004, 0.005), rough=0.2, page=screens.dash),
}


# What the red lamps give off when the game lights them. It multiplies a lamp's own glow picture by 4.2 for the brakes and 1.1 for the
# tail light; a lamp without one burns at 3.6 in a lighter red, which its tone mapping turns orange. With these the brightest red
# comes out at (255, 11, 0) on the screen
GLOW = {"tail": (0.80, 0.0032, 0.0016), "brake": (0.45, 0.0018, 0.0009)}


def glow_uv(lamp, rows, n):
    """Where a lamp's strip, `rows` across and n along, lies on the glow picture"""
    u = (0.25 if lamp == "tail" else 0.75) + 0.2 * np.linspace(-1, 1, n)
    return np.stack(np.broadcast_arrays(u[None], np.linspace(0.05, 0.95, rows)[:, None]), -1).reshape(-1, 2)


def glow():
    """The picture behind it: the tail light's half and the brakes', each brightest along the lamp's middle"""
    img = bpy.data.images.get("lc_red_glow")
    if img:
        return img
    n = 32
    px = np.ones((n, 2 * n, 4), np.float32)
    middle = 0.62 + 0.38 * np.sin(math.pi * (np.arange(n) + 0.5) / n)
    for i, lamp in enumerate(GLOW):
        px[:, i * n:(i + 1) * n, :3] = middle[:, None, None] * np.array(GLOW[lamp])
    img = bpy.data.images.new("lc_red_glow", 2 * n, n)
    img.pixels.foreach_set(np.where(px <= 0.0031308, 12.92 * px, 1.055 * px ** (1 / 2.4) - 0.055).ravel())
    img.pack()
    return img


CELL = 0.024           # the honeycomb's cell, metres; skin.py lays the texture's coordinates out in these


def honeycomb(wire=0.17, n=128):
    """One repeat of a honeycomb (a cell wide, root three cells high) as a picture: wires solid, the rest cut out"""
    h = int(round(n * math.sqrt(3)))
    x, y = np.meshgrid((np.arange(n) + 0.5) / n, (np.arange(h) + 0.5) / n)
    far = np.full(x.shape, -1.0)              # the distance from the nearest cell's edge, negative inside the cell
    r3 = math.sqrt(3)
    best = np.full(x.shape, 9.0)
    for cx, cy in ((0, 0), (1, 0), (0.5, r3 / 2), (0, r3), (1, r3)):
        dx, dy = np.abs(x - cx), np.abs(y - cy)
        best = np.minimum(best, np.maximum(dx, 0.5 * dx + r3 / 2 * dy))        # a cell with upright sides, half a unit to each
    far = 0.5 - best
    a = np.clip((wire / 2 - far) * n / 1.5 + 0.5, 0, 1)
    img = bpy.data.images.new("honeycomb", n, h, alpha=True)
    px = np.empty((h, n, 4), np.float32)
    px[..., :3], px[..., 3] = 0.16, a
    img.pixels.foreach_set(px.ravel())
    img.pack()
    return img


def cut(m, picture, b):
    """Solid where the picture's alpha is over a half, nothing elsewhere"""
    over = m.node_tree.nodes.new("ShaderNodeMath")
    over.operation = "GREATER_THAN"
    over.inputs[1].default_value = 0.5
    m.node_tree.links.new(picture.outputs["Alpha"], over.inputs[0])
    m.node_tree.links.new(over.outputs[0], b.inputs["Alpha"])


def pictures(m, b, colour, bumps, rough=None, glow=None):
    """A material's pictures: colour, normals and, where it has them, roughness with metal (in glTF's order: roughness is the
    green, metal the blue) and what glows by itself. The outside's sheet is cut out where its colour picture is clear"""
    link, new = m.node_tree.links.new, m.node_tree.nodes.new
    t, n, nm = new("ShaderNodeTexImage"), new("ShaderNodeTexImage"), new("ShaderNodeNormalMap")
    t.image, n.image = colour, bumps
    link(t.outputs["Color"], b.inputs["Base Color"])
    if colour.name == "lc_exterior_colour":
        cut(m, t, b)
    link(n.outputs["Color"], nm.inputs["Color"])
    link(nm.outputs["Normal"], b.inputs["Normal"])
    if rough:
        r, parts = new("ShaderNodeTexImage"), new("ShaderNodeSeparateColor")
        r.image = rough
        link(r.outputs["Color"], parts.inputs["Color"])
        link(parts.outputs["Green"], b.inputs["Roughness"])
        if rough.name.startswith(("lc_details", "lc_print", "lc_exterior", "lc_bay")):
            link(parts.outputs["Blue"], b.inputs["Metallic"])
    if glow:
        e = new("ShaderNodeTexImage")
        e.image = glow
        link(e.outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = 1.0


def materials():
    out = {}
    for name, d in TABLE.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (*d["rgb"], 1.0)
        b.inputs["Metallic"].default_value = d.get("metallic", 0.0)
        b.inputs["Roughness"].default_value = d["rough"]
        b.inputs["Coat Weight"].default_value = d.get("coat", 0.0)
        b.inputs["Coat Roughness"].default_value = d.get("coat_rough", 0.03)
        if "alpha" in d:
            b.inputs["Alpha"].default_value = d["alpha"]
            m.surface_render_method = "BLENDED"
        if d.get("honeycomb"):
            t = m.node_tree.nodes.new("ShaderNodeTexImage")
            t.image = honeycomb()
            m.node_tree.links.new(t.outputs["Color"], b.inputs["Base Color"])
            cut(m, t, b)
        if "pictures" in d:
            pictures(m, b, *d["pictures"]())
        if "page" in d or "glow" in d:
            t = m.node_tree.nodes.new("ShaderNodeTexImage")
            t.image = d["page"]() if "page" in d else glow()
            m.node_tree.links.new(t.outputs["Color"], b.inputs["Emission Color"])
            b.inputs["Emission Strength"].default_value = 1.0
        if "look" in d:
            d["look"](m)
        m.use_backface_culling = True
        out[name] = m
    return out
