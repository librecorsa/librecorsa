# Shared look-dev environment for Blender scenes (exec'd by kit_blender.py; lookdev.py has the same settings):
# Cycles on the GPU, Nishita sky with a light spring haze, a near-neutral sun, the Standard view transform, exposure calibrated so daylight
# asphalt (albedo 0.045) renders ~70/255. Defines render_view(name, pos, look, fov) in Blender axes (z up).
import math as _m, bpy as _b, mathutils as _mu

_sc = _b.context.scene
_sc.render.engine = "CYCLES"
_sc.cycles.samples = int(opt.get("samples", 96))
_sc.cycles.use_denoising = True
_p = _b.context.preferences.addons["cycles"].preferences
for _t in ("OPTIX", "CUDA"):
    try:
        _p.compute_device_type = _t
        _p.get_devices()
        for _d in _p.devices:
            _d.use = _d.type != "CPU"
        _sc.cycles.device = "GPU"
        break
    except Exception:
        pass
_sc.render.resolution_x, _sc.render.resolution_y = (int(v) for v in opt.get("res", "1280x720").split("x"))
_sc.view_settings.view_transform = opt.get("vt", "Standard")
_sc.view_settings.look = "None"  # Standard keeps paint saturated (AgX bleached orange to salmon)
_sc.view_settings.exposure = float(opt.get("exposure", -3.2))  # daylight asphalt (albedo 0.045) -> ~70/255
_w = _b.data.worlds.new("Sky")
_sc.world = _w
_w.use_nodes = True
_nt = _w.node_tree
_sky = _nt.nodes.new("ShaderNodeTexSky")
_sky.sky_type = "NISHITA"
_el, _az = _m.radians(float(opt.get("sun-elev", 32))), _m.radians(float(opt.get("sun-az", 200)))
_sky.sun_elevation = _el
_sky.sun_rotation = _az
_sky.air_density = 1.0
_sky.dust_density = 0.9
_bg = _nt.nodes["Background"]
_bg.inputs["Strength"].default_value = 0.25
_nt.links.new(_sky.outputs["Color"], _bg.inputs["Color"])
_sun = _b.data.objects.new("Sun", _b.data.lights.new("Sun", "SUN"))
_sc.collection.objects.link(_sun)
_sun.data.energy = 2.6
_sun.data.color = (1.0, 0.99, 0.975)
_sun.data.angle = _m.radians(1.5)
_sun.rotation_euler = _mu.Euler((_m.pi / 2 - _el, 0, _az), "XYZ")
_b.ops.mesh.primitive_plane_add(size=600, location=(0, 0, -0.001))
_g = _b.context.object
_gm = _b.data.materials.new("Ground")
_gm.use_nodes = True
_gb = _gm.node_tree.nodes["Principled BSDF"]
_gb.inputs["Base Color"].default_value = (0.045, 0.045, 0.047, 1)
_gb.inputs["Roughness"].default_value = 0.9
_g.data.materials.append(_gm)


def render_view(name, pos, look, fov):
    cam = _b.data.objects.new("Cam", _b.data.cameras.new("Cam"))
    _sc.collection.objects.link(cam)
    _sc.camera = cam
    cam.data.angle = _m.radians(fov)
    cam.location = pos
    d = _mu.Vector(look) - _mu.Vector(pos)
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    _sc.render.filepath = str(out / f"{name}.png")
    _b.ops.render.render(write_still=True)
    _b.data.objects.remove(cam)
