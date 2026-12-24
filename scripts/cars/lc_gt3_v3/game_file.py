"""The model file as the game wants it.

Blender writes every part of the car as an object of its own. The game (src/lib/ported-car-model.ts) looks for one
root, CAR, that carries the car's measures, and under it BODY (what's sprung), STEER, WHEEL_xx and HUB_xx. The panels that open
are nodes of their own with their origin on the hinge. This step changes the tree and the notes on CAR, and gives the
bonnet an underside; every point of every part stays where Blender put it. Parts that hold both doors at once are
divided left from right.

    python3 scripts/cars/lc_gt3_v3/game_file.py IN.glb OUT.glb

Axes here are the file's: x to the car's left, y up, z forward, metres.
"""
import io
import json
import re
import struct
import sys

import numpy as np
from PIL import Image

CORNERS = ("LF", "RF", "LR", "RR")
# with the car on its wheels: tyre radius and half the tread's width
TYRE = {"F": (0.340, 0.1575), "R": (0.3525, 0.1625)}
WHEELBASE = 2.70
TRACK = {"front": 1.70, "rear": 1.69}

# what goes with a door, and where its hinge stands; what goes with the bonnet, and the line it turns on
DOOR_PARTS = ("door", "interior_door", "side_glass", "mirrors")
DOOR_HINGE = (0.900, 0.343, 0.430)
DOOR_MIRRORS = {"MIRROR_1": 1, "MIRROR_2": -1}
BONNET_PARTS = ("bonnet", "bonnet_openings")
BONNET_HINGE = (0.0, 0.850, 0.530)
CABIN_PARTS = ("interior_", "seat_", "STEER_", "ROT_", "BELTS_")
# The materials that are one plain colour. A field of each goes on one small picture, so that parts in different colours are
# drawn in one go: on the wheels, brakes and doors alone that saves some seventy draw calls
PLAIN = ("liner_black", "trim_black_satin", "alloy_anodised", "steel_dark", "alloy_bare", "rim_alloy_black", "hub_nut_alloy",
         "brake_caliper_teal", "interior_cage")
FIELD = 16
# What the game takes a textured rim's colour for when it blurs the rim at speed
TEXTURED_RIM = (0.18, 0.18, 0.19)
# A part whose name has one of these words the game leaves as it is, to find its lamps, glass and displays
# (PRESERVED_BODY_NODE_RE in src/lib/ported-car-model.ts). What else such a part is made of can go with the rest of the car
KEPT = re.compile(r"(?:^|[^a-z])(?:head|light|lamp|tail|brake|stop|rear_?led|mirror|dash|display|screen|glass|lens|beam|bulb|drl|fog)", re.I)
# repeats of the carbon weave's picture in a metre, as on the bonnet's other parts
WEAVE_PER_M = 14.0

CAMERAS = {
    "cockpit": {"pos": [0.362, 0.965, -0.39], "pitchDeg": -4, "fov": 58},
    # between the seats: from behind the helmet the roof and the cage fill the picture
    "shoulder": {"pos": [-0.05, 1.04, -0.58], "pitchDeg": -7, "fov": 61},
    # clear of the roof's vent
    "tcam": {"pos": [0.0, 1.400, -0.55], "pitchDeg": -7, "fov": 58},
    "dash": {"pos": [0.37, 0.89, 0.015], "pitchDeg": -3, "fov": 58},
    # just ahead of the grille
    "bumper": {"pos": [0.0, 0.50, 2.28], "pitchDeg": -3, "fov": 60},
    "nearChase": {"pos": [0.0, 1.55, -5.366], "pitchDeg": -10, "fov": 60},
    "farChase": {"pos": [0.0, 2.05, -7.366], "pitchDeg": -10, "fov": 60},
}


def lamp(name, source, material, colour, **more):
    return {"id": name, "source": source, "nodes": [], "materials": [material], "color": colour, **more}


# The lamps with a signal of their own; the head lamps and the tail ring are the game's own rules (car-headlights.ts)
LAMPS = [
    lamp("brake_blocks", "brake", "lc_brakelight_blocks", [6.0, 0.3, 0.2], lagUpS=0.02, lagDownS=0.05),
    # with the lights on the blocks glow a little too: the ring alone is a thin line from a few cars back
    lamp("tail_blocks", "headlights", "lc_brakelight_blocks", [0.8, 0.04, 0.03]),
    lamp("rain_light", "rain_light", "lc_rain_light_lens", [5.0, 0.2, 0.15], blinkHz=4),
    lamp("hazard_ends", "hazard", "lc_hazard_ends", [5.0, 1.6, 0.1], blinkHz=1.5),
    lamp("side_markers", "headlights", "lc_side_marker", [2.4, 0.8, 0.05]),
]
# The paint is the livery's and the game's; every other material keeps the finish it was made with
PAINT = "body_paint_primary"

# The wheel's knobs: which of the driver's dials each one shows, with the dial's lowest and highest value
KNOBS = {"ROT_TC": ("tcLevel", 0, 12), "ROT_CUT": ("tc2Level", 1, 12), "ROT_SLIP": ("tcSlipAngleLevel", 0, 12),
         "ROT_ABS": ("absLevel", 0, 12), "ROT_MAP": ("engineMap", 1, 5)}
KNOB_SWEEP = 146.0


def moving_parts():
    """What moves by itself or on a switch. A node turns about an axis of its own frame; the wiper has a clip"""
    def turn(name, kind, source, seconds, node, axis, degrees):
        return {"id": name, "kind": kind, "source": source, "durationS": seconds,
                "procedural": {"node": node, "axis": axis, "angleDeg": degrees}}

    return {
        "version": 1,
        "animations": [
            {"id": "wiper", "kind": "wiper", "source": "always", "durationS": 0.6, "clipName": "WIPER"},
            turn("door_left", "door", "open_door", 0.9, "DOOR_L", [0.0, 1.0, 0.0], -62.0),
            turn("door_right", "door", "open_door", 0.9, "DOOR_R", [0.0, 1.0, 0.0], 62.0),
            turn("bonnet", "hood", "extra_b", 1.4, "BONNET", [1.0, 0.0, 0.0], -42.0),
        ],
        "emissives": LAMPS,
        "extraSwitches": [{"slot": "a", "name": "Doors", "defaultOn": False},
                          {"slot": "b", "name": "Bonnet", "defaultOn": False}],
        "windscreen": {"glassNodes": [], "glassMaterials": [], "wiperNodes": ["WIPER"], "bladeCount": 1,
                       "has3dWiperClip": True},
    }


class File:
    """A .glb, opened: `doc` is its tree, `blob` its numbers"""

    def __init__(self, path):
        with open(path, "rb") as file:
            raw = file.read()
        size = struct.unpack_from("<I", raw, 12)[0]
        self.doc = json.loads(raw[20:20 + size])
        at = 20 + size
        self.blob = bytearray(raw[at + 8:at + 8 + struct.unpack_from("<I", raw, at)[0]])

    def save(self, path):
        while len(self.blob) % 4:
            self.blob.append(0)
        self.doc["buffers"][0]["byteLength"] = len(self.blob)
        text = json.dumps(self.doc, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        with open(path, "wb") as out:
            out.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(self.blob)))
            out.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
            out.write(struct.pack("<II", len(self.blob), 0x004E4942) + bytes(self.blob))

    def read(self, accessor):
        a = self.doc["accessors"][accessor]
        view = self.doc["bufferViews"][a["bufferView"]]
        kind = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
        wide = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        assert "byteStride" not in view, "the numbers are expected one after the other, as Blender writes them"
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        out = np.frombuffer(bytes(self.blob[start:start + a["count"] * wide * kind().nbytes]), kind)
        return out.reshape(-1, wide) if wide > 1 else out

    def add(self, numbers, target, **about):
        """`target`: what the graphics card uses the numbers for, None when it doesn't get them"""
        while len(self.blob) % 4:
            self.blob.append(0)
        data = numbers.tobytes()
        view = {"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(data)}
        self.doc["bufferViews"].append(view if target is None else {**view, "target": target})
        self.blob += data
        self.doc["accessors"].append({"bufferView": len(self.doc["bufferViews"]) - 1, "count": len(numbers), **about})
        return len(self.doc["accessors"]) - 1

    def add_indices(self, numbers):
        return self.add(numbers.astype(np.uint32), 34963, componentType=5125, type="SCALAR")

    def add_points(self, numbers, target=34962):
        numbers = numbers.astype(np.float32)
        ends = {"min": numbers.min(axis=0).tolist(), "max": numbers.max(axis=0).tolist()}
        kind = {1: "SCALAR", 2: "VEC2", 3: "VEC3", 4: "VEC4"}[numbers.shape[1]]
        return self.add(numbers, target, componentType=5126, type=kind, **ends)

    def add_picture(self, name, texels):
        """A small picture (rows of 0..255 RGB) as a texture"""
        file = io.BytesIO()
        Image.fromarray(texels.astype(np.uint8)).save(file, "PNG")
        while len(self.blob) % 4:
            self.blob.append(0)
        self.doc["bufferViews"].append({"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(file.getvalue())})
        self.blob += file.getvalue()
        self.doc["images"].append({"name": name, "mimeType": "image/png", "bufferView": len(self.doc["bufferViews"]) - 1})
        self.doc["textures"].append({"source": len(self.doc["images"]) - 1})
        return {"index": len(self.doc["textures"]) - 1}

    def picture(self, texture, uv):
        """What a texture shows at one spot (0..1)"""
        view = self.doc["bufferViews"][self.doc["images"][self.doc["textures"][texture["index"]]["source"]]["bufferView"]]
        image = Image.open(io.BytesIO(bytes(self.blob[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]))).convert("RGB")
        return np.array(image.getpixel((int(uv[0] * image.width), int(uv[1] * image.height)))) / 255

    def node(self, name):
        found = [i for i, n in enumerate(self.doc["nodes"]) if n["name"] == name]
        assert len(found) == 1, f"{len(found)} nodes are called {name}"
        return found[0]

    def add_node(self, name, children=(), at=None, mesh=None):
        n = {"name": name}
        if children:
            n["children"] = list(children)
        if at is not None:
            n["translation"] = [float(v) for v in at]
        if mesh is not None:
            n["mesh"] = mesh
        self.doc["nodes"].append(n)
        return len(self.doc["nodes"]) - 1

    def half(self, mesh, side):
        """A copy of a mesh with only the triangles on one side of the car (side: 1 left, -1 right), on the same points"""
        parts = []
        for part in self.doc["meshes"][mesh]["primitives"]:
            corners = self.read(part["indices"]).reshape(-1, 3)
            across = self.read(part["attributes"]["POSITION"])[:, 0][corners].mean(axis=1)
            keep = corners[across * side > 0]
            if len(keep):
                parts.append({**part, "indices": self.add_indices(keep.reshape(-1))})
        self.doc["meshes"].append({"name": f"{self.doc['meshes'][mesh].get('name', 'part')}_{'L' if side > 0 else 'R'}",
                                   "primitives": parts})
        return len(self.doc["meshes"]) - 1


def keep_cabin_dry(glb):
    """The game puts rain and road dirt on every material but the cabin's, which it knows by the name. The cabin's
    metal, trim and suede get materials of their own that say so"""
    doc = glb.doc
    names = [m["name"] for m in doc["materials"]]
    inside = {}
    for n in doc["nodes"]:
        if "mesh" not in n or not n["name"].startswith(CABIN_PARTS):
            continue
        for part in doc["meshes"][n["mesh"]]["primitives"]:
            old = part["material"]
            if names[old].startswith(("interior_", "seat_", "INT_")):
                continue
            if old not in inside:
                inside[old] = len(doc["materials"])
                doc["materials"].append({**doc["materials"][old], "name": f"interior_{names[old]}"})
            part["material"] = inside[old]


def linear(v):
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


def as_shown(v):
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055)


def plain_field(glb, part, names):
    """Colour (linear), roughness, metal and lacquer of a piece that is all one colour, or None: its material is, or all of it lies on
    one spot of the picture the outside's details are on. The shade baked into a piece in the engine bay becomes part of its colour"""
    material = glb.doc["materials"][part["material"]]
    pbr, where = material["pbrMetallicRoughness"], part["attributes"]
    name = names[part["material"]]
    if name.removeprefix("interior_") in PLAIN or name in PLAIN:
        colour, rough, metal = np.array(pbr["baseColorFactor"][:3]), pbr["roughnessFactor"], pbr.get("metallicFactor", 1.0)
    elif name == "exterior_details" and np.ptp(uv := glb.read(where["TEXCOORD_0"]), axis=0).max() == 0:
        colour = linear(glb.picture(pbr["baseColorTexture"], uv[0])[:3])
        _, rough, metal = glb.picture(pbr["metallicRoughnessTexture"], uv[0])[:3]
    else:
        return None
    if "COLOR_0" in where:
        colour = colour * glb.read(where["COLOR_0"])[:, :3].mean() / 65535
    coat = material.get("extensions", {}).get("KHR_materials_clearcoat", {}).get("clearcoatFactor", 0.0)
    return (*np.round(colour, 5).tolist(), round(float(rough), 3), round(float(metal), 3), round(coat, 3))


def share_plain(glb):
    """Puts the plain colours on one picture, once for the outside and once for the cabin, which the game treats differently.
    The finish picture has the lacquer in red, the roughness in green and the metal in blue"""
    doc = glb.doc
    names = [m["name"] for m in doc["materials"]]
    found = [(part, field) for mesh in doc["meshes"] for part in mesh["primitives"] if (field := plain_field(glb, part, names))]
    fields = sorted({field for _, field in found})
    table = np.array(fields)
    pictures = [glb.add_picture(name, np.round(255 * v).repeat(FIELD, 0)[None].repeat(FIELD, 0))
                for name, v in (("plain_colours", as_shown(table[:, :3])), ("plain_finish", table[:, [5, 3, 4]]))]
    shared = {}
    for inside in ("", "interior_"):
        # The game's far cars take one colour from a picture, unless it is said to be made of fields (car-far-lod.ts)
        doc["materials"].append({"name": f"{inside}plain_colours", "extras": {"colourFields": True},
                                 "pbrMetallicRoughness": {"baseColorTexture": pictures[0], "metallicRoughnessTexture": pictures[1]},
                                 "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1, "clearcoatTexture": pictures[1]}}})
        shared[inside] = len(doc["materials"]) - 1
    at = {}
    for part, field in found:
        points = doc["accessors"][part["attributes"]["POSITION"]]["count"]
        u = (fields.index(field) + 0.5) / len(fields)
        if (points, u) not in at:
            at[points, u] = glb.add_points(np.tile([u, 0.5], (points, 1)))
        part["material"] = shared["interior_" if names[part["material"]].startswith("interior_") else ""]
        part["attributes"] = {k: v for k, v in part["attributes"].items() if k != "COLOR_0"} | {"TEXCOORD_0": at[points, u]}


def note_blur(glb):
    """At speed the game lays a disc over a rim (src/lib/render/wheel-blur.ts) in the mean colour of its materials, where a textured one
    counts as TEXTURED_RIM. The rim's black and its other plain colours lie on one picture now, so each wheel says that mean"""
    doc = glb.doc
    black = next(m for m in doc["materials"] if m["name"] == "rim_alloy_black")["pbrMetallicRoughness"]["baseColorFactor"][:3]
    for c in CORNERS:
        doc["nodes"][glb.node(f"WHEEL_{c}")]["extras"] = {"blurColor": np.mean([black, TEXTURED_RIM], axis=0).round(4).tolist()}


def join_lights(glb, notes):
    """The shift lights in one piece for each row. Each light lies on a field of its own on one small picture, by its place in
    the car's table, and the game lights the fields (src/lib/render/ported-wheel-dash.ts)"""
    doc, table, rows = glb.doc, notes["revLeds"]["leds"], {}
    unlit = []
    for k, light in enumerate(table):
        n = glb.node(light["node"])
        part, = doc["meshes"][doc["nodes"][n]["mesh"]]["primitives"]
        pbr = doc["materials"][part["material"]]["pbrMetallicRoughness"]
        unlit.append(pbr["baseColorFactor"][:3])
        points = doc["accessors"][part["attributes"]["POSITION"]]["count"]
        part["attributes"] = {**part["attributes"], "TEXCOORD_0": glb.add_points(np.tile([(k + 0.5) / len(table), 0.5], (points, 1)))}
        row = light["node"].rsplit("_", 1)[0]
        rows.setdefault(row, []).append((n, part))
        light.update(node=row, field=k)
    picture = glb.add_picture("rev_lights", np.round(255 * as_shown(np.array(unlit))).repeat(FIELD, 0)[None].repeat(FIELD, 0))
    doc["materials"].append({"name": "lc_rev_led", "extras": {"colourFields": True}, "pbrMetallicRoughness": {
        "baseColorTexture": picture, "metallicFactor": 0, "roughnessFactor": pbr["roughnessFactor"]}})
    for row, lights in rows.items():
        for _, part in lights:
            part["material"] = len(doc["materials"]) - 1
        first = doc["nodes"][lights[0][0]]
        first["name"] = row
        doc["meshes"].append({"name": row, "primitives": join(glb, [part for _, part in lights])})
        first["mesh"] = len(doc["meshes"]) - 1
    gone = {n for lights in rows.values() for n, _ in lights[1:]}
    for n in doc["nodes"]:
        if "children" in n:
            n["children"] = [c for c in n["children"] if c not in gone]
    return gone


def move_part(glb, material, source, target):
    """Hands the piece in one material from one part to another that stands in the same place"""
    doc = glb.doc
    a, b = (doc["meshes"][doc["nodes"][glb.node(n)]["mesh"]] for n in (source, target))
    moved = [p for p in a["primitives"] if doc["materials"][p["material"]]["name"] == material]
    a["primitives"] = [p for p in a["primitives"] if p not in moved]
    b["primitives"] = join(glb, b["primitives"] + moved)


def shade_carbon(glb, nodes):
    """The carbon in the engine bay has its shade baked in; the rest of the body's gets a white one, so that the game can
    draw all of it in one go"""
    doc, white = glb.doc, {}
    for n in nodes:
        for part in doc["meshes"][doc["nodes"][n]["mesh"]]["primitives"] if "mesh" in doc["nodes"][n] else ():
            if doc["materials"][part["material"]]["name"] != "carbon_fibre" or "COLOR_0" in part["attributes"]:
                continue
            points = doc["accessors"][part["attributes"]["POSITION"]]["count"]
            if points not in white:
                white[points] = glb.add(np.full((points, 4), 65535, np.uint16), 34962, componentType=5123, type="VEC4", normalized=True)
            part["attributes"] = {**part["attributes"], "COLOR_0": white[points]}


def edges_back(glb):
    """The paint's rolled edges lie one picture beside the map in the built model, so that no livery is drawn on them (paint_map.py). The game gets them on the
    map itself, as its pictures don't repeat"""
    doc, done = glb.doc, {}
    for mesh in doc["meshes"]:
        for part in mesh["primitives"]:
            if doc["materials"][part["material"]]["name"] == PAINT:
                k = part["attributes"]["TEXCOORD_0"]
                if k not in done:
                    uv = glb.read(k).copy()
                    uv[:, 0] -= uv[:, 0] > 1
                    done[k] = glb.add_points(uv)
                part["attributes"] = {**part["attributes"], "TEXCOORD_0": done[k]}


def layout(glb, part):
    """What two pieces need to have in common to become one"""
    about = lambda a: (a["componentType"], a["type"], a.get("normalized", False))
    return (part["material"], *sorted((k, *about(glb.doc["accessors"][v])) for k, v in part["attributes"].items()))


def join(glb, parts):
    """The pieces of some meshes that hang in the same place, with one piece for each material"""
    alike, out = {}, []
    for part in parts:
        if "targets" in part:
            out.append(part)
        else:
            alike.setdefault(layout(glb, part), []).append(part)
    for group in alike.values():
        if len(group) == 1:
            out.append(group[0])
            continue
        attributes, corners, points = {}, [], 0
        for part in group:
            corners.append(glb.read(part["indices"]).astype(np.uint32) + points)
            points += glb.doc["accessors"][part["attributes"]["POSITION"]]["count"]
        for name, first in group[0]["attributes"].items():
            numbers = np.concatenate([glb.read(part["attributes"][name]) for part in group])
            if name == "POSITION":
                attributes[name] = glb.add_points(numbers)
            else:
                kind = {k: v for k, v in glb.doc["accessors"][first].items() if k in ("componentType", "type", "normalized")}
                attributes[name] = glb.add(numbers, 34962, **kind)
        out.append({**group[0], "attributes": attributes, "indices": glb.add_indices(np.concatenate(corners))})
    return out


def join_nodes(glb, nodes, into):
    """Moves the pieces of `nodes`, which must hang in the same place, to the first of them; glass and mirrors stay where they are. Gives back the
    nodes that still hold something"""
    doc = glb.doc
    place = lambda n: {k: v for k, v in doc["nodes"][n].items() if k in ("translation", "rotation", "scale")}
    nodes = [n for n in nodes if "mesh" in doc["nodes"][n] and "extras" not in doc["nodes"][n] and place(n) == place(into)]
    common, stay = [], {}
    for n in nodes:
        for part in doc["meshes"][doc["nodes"][n]["mesh"]]["primitives"]:
            see_through = doc["materials"][part["material"]].get("alphaMode") == "BLEND"
            (stay.setdefault(n, []) if see_through and n != into else common).append(part)
    for n in nodes:
        parts = join(glb, common) if n == into else stay.get(n)
        if parts:
            doc["meshes"].append({"name": doc["nodes"][n]["name"], "primitives": parts})
            doc["nodes"][n]["mesh"] = len(doc["meshes"]) - 1
    return {n for n in nodes if n != into and n not in stay}


def free_plain_parts(glb, nodes):
    """Takes the ordinary pieces out of parts the game leaves alone for their names, into nodes of their own that it may join with the rest"""
    doc, new = glb.doc, []
    for n in nodes:
        node = doc["nodes"][n]
        if "mesh" not in node or "extras" in node or "children" in node or not KEPT.search(node["name"]):
            continue
        parts = doc["meshes"][node["mesh"]]["primitives"]
        special = [p for p in parts if KEPT.search(doc["materials"][p["material"]]["name"]) or doc["materials"][p["material"]].get("alphaMode") == "BLEND"
                   or doc["materials"][p["material"]]["name"].startswith("lc_")]
        ordinary = [p for p in parts if p not in special]
        if not ordinary:
            continue
        doc["meshes"].append({"name": f"plain_{len(new)}", "primitives": ordinary})
        new.append(glb.add_node(f"plain_{len(new)}", at=node.get("translation"), mesh=len(doc["meshes"]) - 1))
        if special:
            doc["meshes"].append({"name": node["name"], "primitives": special})
            node["mesh"] = len(doc["meshes"]) - 1
        else:
            del node["mesh"]
    return new


def line_bonnet(glb):
    """The bonnet's underside: its own skin 3 mm further in, turned over, in bare carbon. A face is drawn from its front
    only, so without this an open bonnet is see-through from below"""
    skin = glb.doc["meshes"][glb.doc["nodes"][glb.node("bonnet")]["mesh"]]["primitives"]
    outer = skin[0]
    points = glb.read(outer["attributes"]["POSITION"])
    normals = glb.read(outer["attributes"]["NORMAL"])
    carbon = next(i for i, m in enumerate(glb.doc["materials"]) if m["name"] == "carbon_fibre")
    skin.append({
        "attributes": {
            "POSITION": glb.add_points(points - normals * 0.003),
            "NORMAL": glb.add_points(-normals),
            "TEXCOORD_0": glb.add_points(points[:, [0, 2]] * WEAVE_PER_M),
        },
        "indices": glb.add_indices(glb.read(outer["indices"]).reshape(-1, 3)[:, ::-1].reshape(-1)),
        "material": carbon,
    })


def turned(base, axis, degrees):
    """The rotations (x, y, z, w) of a node that rests at `base`, turned by each of `degrees` about x or y of its own"""
    half = np.radians(degrees) / 2
    x, y, z, w = base
    s, c = np.sin(half), np.cos(half)
    if axis == "x":
        return np.stack([x * c + w * s, y * c + z * s, z * c - y * s, w * c - x * s], axis=1)
    return np.stack([x * c - z * s, y * c + w * s, z * c + x * s, w * c - y * s], axis=1)


def sweep_wiper(glb):
    """The wiper's stroke as a clip: from its park out to the driver's side, back through park to the other side, and
    home. Along the way the arm lifts, the blade tips and its rubber bends by the numbers in the model's notes, which
    keep it on the curved glass. The game steps through the clip in time with the water it wipes off
    (src/lib/render/windscreen-water.ts, the same swing in its own words)"""
    doc = glb.doc
    notes = doc["nodes"][glb.node("WIPER")]["extras"]["wiper"]
    order = np.argsort(notes["turns"])
    turns = np.array(notes["turns"])[order]
    time = np.linspace(0.0, 1.0, 65)
    # the game's swing is the same to both sides, so the driver's end (the shorter one) sets it
    turn = turns[0] * np.sin(2 * np.pi * time)

    def along(key):
        return np.interp(turn, turns, np.array(notes[key])[order])

    clock = glb.add_points(time[:, None], None)
    clip = {"name": "WIPER", "samplers": [], "channels": []}

    def track(node, path, values):
        clip["channels"].append({"sampler": len(clip["samplers"]), "target": {"node": node, "path": path}})
        clip["samplers"].append({"input": clock, "output": glb.add_points(values, None), "interpolation": "LINEAR"})

    for name, axis, degrees in (("WIPER", "y", turn), ("WIPER_ARM", "x", along("lifts")), ("WIPER_BLADE", "x", along("tips"))):
        node = glb.node(name)
        track(node, "rotation", turned(doc["nodes"][node].get("rotation", (0.0, 0.0, 0.0, 1.0)), axis, degrees))
    track(glb.node("wiper_blade"), "weights", along("bends")[:, None])
    doc.setdefault("animations", []).append(clip)


def hang(glb, node, hinge):
    """Puts a node under a hinge without moving it: the hinge's place is taken off its own"""
    n = glb.doc["nodes"][node]
    n["translation"] = [a - b for a, b in zip(n.get("translation", [0.0, 0.0, 0.0]), hinge)]


def arrange(glb):
    doc = glb.doc
    top = doc["scenes"][0]["nodes"]
    car = glb.node("CAR")
    notes = doc["nodes"][car]["extras"]

    note_blur(glb)
    keep_cabin_dry(glb)
    share_plain(glb)
    edges_back(glb)
    for mesh in doc["meshes"]:
        mesh["primitives"] = join(glb, mesh["primitives"])
    move_part(glb, "lc_headlight_ring", "hardware", "headlights")

    loose = {i for i in top if i != car} - join_lights(glb, notes)
    axle = {glb.node(f"{kind}_{c}") for kind in ("WHEEL", "HUB") for c in CORNERS} | {glb.node("STEER")}

    doors = {}
    for side, name in ((1, "DOOR_L"), (-1, "DOOR_R")):
        hinge = (side * DOOR_HINGE[0], *DOOR_HINGE[1:])
        hung = []
        for part in DOOR_PARTS:
            whole = glb.node(part)
            hung.append(glb.add_node(f"{part}_{'L' if side > 0 else 'R'}", mesh=glb.half(doc["nodes"][whole]["mesh"], side)))
        hung += [glb.node(m) for m, s in DOOR_MIRRORS.items() if s == side]
        for n in hung:
            hang(glb, n, hinge)
        empty = join_nodes(glb, hung, hung[0])
        doors[name] = glb.add_node(name, [n for n in hung if n not in empty], hinge)
        loose -= set(hung)
    gone = {glb.node(part) for part in DOOR_PARTS}

    line_bonnet(glb)
    lid = [glb.node(part) for part in BONNET_PARTS]
    for n in lid:
        hang(glb, n, BONNET_HINGE)
    empty = join_nodes(glb, lid, lid[0])
    bonnet = glb.add_node("BONNET", [n for n in lid if n not in empty], BONNET_HINGE)

    # The rain looks for glass whose name has no "screen" in it, which is how it tells a windscreen from a display
    glass = doc["nodes"][glb.node("windscreen")]
    glass["name"] = doc["meshes"][glass["mesh"]]["name"] = "windshield"
    # A far car leaves out what is inside it, which the game too tells by the name: the engine bay is
    next(m for m in doc["materials"] if m["name"] == "bay_details")["name"] = "interior_bay_details"
    # The screen on the dash shows a camera's picture, this many degrees wide, where the door mirrors reflect
    doc["nodes"][glb.node("MIRROR_0")]["extras"]["mirror"]["cameraDeg"] = 60

    # Each corner's brake and upright steer together
    for c in CORNERS:
        hub = doc["nodes"][glb.node(f"HUB_{c}")]
        empty = join_nodes(glb, hub["children"], hub["children"][0])
        hub["children"] = [n for n in hub["children"] if n not in empty]

    fixed = sorted(loose - axle - gone - set(lid))
    fixed += free_plain_parts(glb, fixed)
    shade_carbon(glb, fixed)
    body = glb.add_node("BODY", [*fixed, *doors.values(), bonnet])
    doc["nodes"][car]["children"] = [body, *sorted(axle)]
    doc["scenes"][0]["nodes"] = [car]

    at = {c: doc["nodes"][glb.node(f"WHEEL_{c}")]["translation"] for c in CORNERS}
    end = {c: "F" if c.endswith("F") else "R" for c in CORNERS}
    sweep_wiper(glb)
    notes.update({
        "wheelCentres": {f"WHEEL_{c}": [round(v, 5) for v in at[c]] for c in CORNERS},
        "tyreRadius": {c: TYRE[end[c]][0] for c in CORNERS},
        "tyreHalfWidth": {c: TYRE[end[c]][1] for c in CORNERS},
        "wheelbaseM": WHEELBASE,
        "trackWidthM": TRACK,
        "cameras": CAMERAS,
        "source": {"title": "LC-GT3", "author": "LibreCorsa", "license": "AGPL-3.0",
                   "note": "Modelled by scripts/cars/build_lc_gt3_v3.py"},
        "extFx": moving_parts(),
        "rotaries": [{"node": knob, "dial": dial, "min": low, "max": high, "fromDeg": -KNOB_SWEEP, "toDeg": KNOB_SWEEP}
                     for knob, (dial, low, high) in KNOBS.items()],
    })
    for m in doc["materials"]:
        if m["name"] != PAINT:
            m["extras"] = {**m.get("extras", {}), "ownFinish": True}


def main(source, target):
    glb = File(source)
    arrange(glb)
    drop_unused(glb)
    glb.save(target)
    print(f"{target}: {len(glb.doc['nodes'])} nodes, {len(glb.blob) / 1e6:.2f} MB of numbers")


def drop_unused(glb):
    """The nodes and meshes of the parts that were divided are left out; the rest are counted anew"""
    doc = glb.doc
    used, queue = [], list(doc["scenes"][0]["nodes"])
    while queue:
        i = queue.pop()
        used.append(i)
        queue += doc["nodes"][i].get("children", [])
    used.sort()
    place = {old: new for new, old in enumerate(used)}
    doc["nodes"] = [doc["nodes"][i] for i in used]
    for n in doc["nodes"]:
        if "children" in n:
            n["children"] = [place[c] for c in n["children"]]
    doc["scenes"][0]["nodes"] = [place[i] for i in doc["scenes"][0]["nodes"]]
    for clip in doc.get("animations", []):
        for channel in clip["channels"]:
            channel["target"]["node"] = place[channel["target"]["node"]]
    meshes = sorted({n["mesh"] for n in doc["nodes"] if "mesh" in n})
    place = {old: new for new, old in enumerate(meshes)}
    doc["meshes"] = [doc["meshes"][i] for i in meshes]
    for n in doc["nodes"]:
        if "mesh" in n:
            n["mesh"] = place[n["mesh"]]


if __name__ == "__main__":
    main(*sys.argv[1:3])
