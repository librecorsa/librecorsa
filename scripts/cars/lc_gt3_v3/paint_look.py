"""
How the car's paint looks close up, whatever livery it wears: the lacquer's slight orange peel, fine flake in the base coat (it only shows
where a livery's paint is metallic), and the shade that gathers in shut lines and vents, worked out from the finished car.
"""
import math

import bpy
import numpy as np

import lettering as A
from paint_map import PAINT, SCALE, SIZE
from wheel_print import picture

SHADE = 2048                              # the shade's picture: half as fine as a livery's
PEEL, FLAKE = 0.128, 0.064                # metres that one repeat of the peel and of the flake covers
WHITE = (0.80, 0.81, 0.82)


def ripples(n, tile, waves, slope, seed):
    """Smooth random bumps that close on themselves, between `waves` metres long, their steepest slopes about `slope` (as normals)"""
    rng = np.random.default_rng(seed)
    f = np.hypot(*np.meshgrid(np.fft.fftfreq(n, tile / n), np.fft.fftfreq(n, tile / n)))
    a, b = 1 / waves[1], 1 / waves[0]
    h = np.fft.ifft2(np.fft.fft2(rng.standard_normal((n, n))) * np.exp(-(np.log(np.maximum(f, 1e-3) / math.sqrt(a * b)) / math.log(b / a)) ** 2 * 4)).real
    d = np.hypot(np.roll(h, -1, 0) - h, np.roll(h, -1, 1) - h) / (tile / n)
    return h * slope / np.percentile(d, 90)


def flakes(n, tilt, seed):
    """Normals of the metal flakes in the base coat: each texel leans its own way, by up to `tilt`"""
    rng = np.random.default_rng(seed)
    a, r = rng.uniform(0, 2 * math.pi, (n, n)), tilt * rng.random((n, n)) ** 2
    N = np.stack([r * np.cos(a), r * np.sin(a), np.ones((n, n))], -1)
    return N / np.linalg.norm(N, axis=-1, keepdims=True) * 0.5 + 0.5


def dress(m):
    """Gives the paint its pictures"""
    nt = m.node_tree
    new, link, b = nt.nodes.new, nt.links.new, nt.nodes["Principled BSDF"]
    base = new("ShaderNodeTexImage")               # what a livery replaces: plain white, and big enough that a phone doesn't shrink the livery to nothing
    base.image = picture("lc_paint_colour", np.tile(np.array(WHITE), (1024, 1024, 1)), True)
    link(base.outputs["Color"], b.inputs["Base Color"])
    uv = new("ShaderNodeUVMap")
    uv.uv_map = "UVMap"
    whole = SIZE * SCALE / 1e3                      # metres across the paint's map
    for name, socket, tile, px in (("lc_paint_flake", "Normal", FLAKE, flakes(256, 0.16, 5)),
                                   ("lc_paint_peel", "Coat Normal", PEEL, A.heights_to_normals(ripples(256, PEEL, (0.0025, 0.009), 0.008, 3), (PEEL / 256,) * 2))):
        at, t, n = new("ShaderNodeMapping"), new("ShaderNodeTexImage"), new("ShaderNodeNormalMap")
        at.inputs["Scale"].default_value = (round(whole / tile),) * 2 + (1.0,)
        t.image = picture(name, px, False)
        link(uv.outputs[0], at.inputs[0])
        link(at.outputs[0], t.inputs[0])
        link(t.outputs["Color"], n.inputs["Color"])
        link(n.outputs["Normal"], b.inputs[socket])
    shade = new("ShaderNodeTexImage")
    shade.name = "shade"
    shade.image = bpy.data.images.new("lc_paint_shade", 8, 8)
    shade.image.generated_color = (1, 1, 1, 1)
    group = bpy.data.node_groups.get("glTF Material Output")
    if not group:
        group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        group.nodes.new("NodeGroupInput")
    g = new("ShaderNodeGroup")
    g.node_tree = group
    link(shade.outputs["Color"], g.inputs["Occlusion"])


def aside(me, back):
    """Brings the rolled edges, which lie one picture further to the right (paint_map.ASIDE), onto the picture, and with -1 back again"""
    uv = np.empty(2 * len(me.loops), np.float32)
    data = me.uv_layers[0].data
    data.foreach_get("uv", uv)
    if back > 0:
        me["aside"] = (uv[::2] > 1).tobytes()
    uv[::2] -= back * np.frombuffer(me["aside"], bool)
    data.foreach_set("uv", uv)
    if back < 0:
        del me["aside"]


def bake(reach=0.22, samples=24):
    """Works the shade out from the car as it stands: how much of the sky each spot of the paint sees within `reach` metres"""
    scene = bpy.context.scene
    im = bpy.data.images.new("baked", SHADE, SHADE, float_buffer=True)
    im.colorspace_settings.name = "Non-Color"
    im.generated_color = (1, 1, 1, 1)
    dummy, mine, added = bpy.data.images.new("dummy", 8, 8), [], []
    for m in bpy.data.materials:
        if m.node_tree:
            t = m.node_tree.nodes.new("ShaderNodeTexImage")
            t.image = im if m.name == PAINT else dummy
            m.node_tree.nodes.active = t
            added.append((m, t))
    for o in bpy.data.objects:
        o.select_set(False)
    for o in bpy.data.objects:
        if o.type == "MESH" and any(s.material and s.material.name == PAINT for s in o.material_slots):
            o.select_set(True)
            mine.append(o)
    for o in mine:
        aside(o.data, 1)                       # (the shade is worked out on the rolled edges too)
    bpy.context.view_layer.objects.active = mine[0]
    if not scene.world:
        scene.world = bpy.data.worlds.new("shade")
    scene.render.engine = "CYCLES"
    scene.cycles.device, scene.cycles.samples, scene.cycles.use_denoising = "CPU", samples, False
    scene.world.light_settings.distance = reach
    scene.render.threads_mode, scene.render.threads = "FIXED", 2
    scene.render.bake.margin = 6
    bpy.ops.object.bake(type="AO", use_clear=False)
    for o in mine:
        aside(o.data, -1)
    px = np.empty(SHADE * SHADE * 4, np.float32)
    im.pixels.foreach_get(px)
    a = px.reshape(SHADE, SHADE, 4)[..., 0]
    a = np.clip(a, 0, 1)
    for m, t in added:
        m.node_tree.nodes.remove(t)
    for k in (im, dummy):
        bpy.data.images.remove(k)
    soft = sum(np.roll(np.roll(a, i, 0), j, 1) * w for i, j, w in ((0, 0, 4), (1, 0, 2), (-1, 0, 2), (0, 1, 2), (0, -1, 2), (1, 1, 1), (1, -1, 1), (-1, 1, 1), (-1, -1, 1))) / 16
    shade = bpy.data.materials[PAINT].node_tree.nodes["shade"]
    shade.image = picture("lc_paint_shade", np.repeat(soft[..., None], 3, 2), False)
