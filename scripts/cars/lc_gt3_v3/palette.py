"""The LC-GT3 v3's materials, by the names the game's shaders look for (src/lib/render/ported-car-materials.ts)."""
import math

import bpy
import numpy as np

import tyres

# name: colour (linear), metallic, roughness, and what else
TABLE = {
    "body_paint_primary": dict(rgb=(0.80, 0.81, 0.82), rough=0.30, coat=1.0),
    "body_paint_accent": dict(rgb=(0.003, 0.15, 0.175), rough=0.30, coat=1.0),
    "carbon_fibre": dict(rgb=(0.012, 0.012, 0.013), rough=0.35, coat=0.3),
    "trim_black_satin": dict(rgb=(0.016, 0.016, 0.018), rough=0.55),
    "liner_black": dict(rgb=(0.008, 0.008, 0.009), rough=0.9),
    "grille_mesh_black": dict(rgb=(0.02, 0.02, 0.022), rough=0.6),
    "grille_mesh_sheet": dict(rgb=(0.02, 0.02, 0.022), rough=0.6, honeycomb=True),
    "glass_window_tint": dict(rgb=(0.03, 0.035, 0.04), rough=0.03, alpha=0.45),
    "lc_headlight_lens": dict(rgb=(0.02, 0.022, 0.025), rough=0.08, alpha=0.45),
    "lc_headlight_housing": dict(rgb=(0.01, 0.01, 0.011), rough=0.4),
    "lc_headlight_ring": dict(rgb=(0.9, 0.95, 1.0), rough=0.3, emission=((0.85, 0.93, 1.0), 6.0)),
    "lc_taillight_ring": dict(rgb=(0.6, 0.02, 0.02), rough=0.3, emission=((1.0, 0.03, 0.02), 5.0)),
    "lc_rain_light_lens": dict(rgb=(0.10, 0.004, 0.004), rough=0.2),
    "alloy_bare": dict(rgb=(0.55, 0.55, 0.56), metallic=1.0, rough=0.35),
    "steel_dark": dict(rgb=(0.12, 0.12, 0.125), metallic=1.0, rough=0.4),
    "exhaust_titanium": dict(rgb=(0.50, 0.45, 0.40), metallic=1.0, rough=0.35),
    "mirror_glass": dict(rgb=(0.8, 0.8, 0.8), metallic=1.0, rough=0.02),
    "tyre_rubber": dict(rgb=(0.02, 0.02, 0.021), rough=0.86, pictures="tyre"),
    "rim_alloy_black": dict(rgb=(0.045, 0.047, 0.051), metallic=0.9, rough=0.34, coat=0.25),
    "hub_nut_alloy": dict(rgb=(0.36, 0.035, 0.022), metallic=1.0, rough=0.30),
    "brake_disc_iron": dict(rgb=(0.42, 0.41, 0.40), metallic=1.0, rough=0.36),
    "brake_caliper_teal": dict(rgb=(0.004, 0.17, 0.195), metallic=0.15, rough=0.32, coat=0.5),
    "lc_print_white": dict(rgb=(0.74, 0.74, 0.73), rough=0.5),
    "tow_red": dict(rgb=(0.55, 0.01, 0.008), rough=0.5),
}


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
        if "emission" in d:
            b.inputs["Emission Color"].default_value = (*d["emission"][0], 1.0)
            b.inputs["Emission Strength"].default_value = d["emission"][1]
        if "alpha" in d:
            b.inputs["Alpha"].default_value = d["alpha"]
            m.surface_render_method = "BLENDED"
        if d.get("honeycomb"):
            t, cut = m.node_tree.nodes.new("ShaderNodeTexImage"), m.node_tree.nodes.new("ShaderNodeMath")
            t.image = honeycomb()
            cut.operation = "GREATER_THAN"
            cut.inputs[1].default_value = 0.5
            m.node_tree.links.new(t.outputs["Color"], b.inputs["Base Color"])
            m.node_tree.links.new(t.outputs["Alpha"], cut.inputs[0])
            m.node_tree.links.new(cut.outputs[0], b.inputs["Alpha"])
        if d.get("pictures") == "tyre":
            colour, bumps = (m.node_tree.nodes.new("ShaderNodeTexImage") for _ in range(2))
            colour.image, bumps.image = tyres.pictures()
            nm = m.node_tree.nodes.new("ShaderNodeNormalMap")
            m.node_tree.links.new(colour.outputs["Color"], b.inputs["Base Color"])
            m.node_tree.links.new(bumps.outputs["Color"], nm.inputs["Color"])
            m.node_tree.links.new(nm.outputs["Normal"], b.inputs["Normal"])
        m.use_backface_culling = True
        out[name] = m
    return out
