"""The model file as the game wants it.

Blender writes every part of the car as an object of its own. The game (src/lib/ported-car-model.ts) looks for one root,
CAR, that carries the car's measures, and under it BODY (what's sprung), STEER, WHEEL_xx and HUB_xx. The panels that open
are nodes of their own with their origin on the hinge. This step changes the tree and the notes on CAR, and gives the
bonnet an underside; every point of every part stays where Blender put it. Parts that hold both doors at once are
divided left from right.

    python3 scripts/cars/lc_gt3_v3/game_file.py IN.glb OUT.glb

Axes here are the file's: x to the car's left, y up, z forward, metres.
"""
import json
import struct
import sys

import numpy as np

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
# repeats of the carbon weave's picture in a metre, as on the bonnet's other parts
WEAVE_PER_M = 14.0

CAMERAS = {
    "cockpit": {"pos": [0.362, 0.965, -0.39], "pitchDeg": -4, "fov": 58},
    "tcam": {"pos": [0.0, 1.323, -0.58], "pitchDeg": -7, "fov": 58},
    "dash": {"pos": [0.37, 0.89, 0.015], "pitchDeg": -3, "fov": 58},
    "bumper": {"pos": [0.0, 0.55, 1.7], "pitchDeg": -3, "fov": 60},
    "nearChase": {"pos": [0.0, 1.55, -5.366], "pitchDeg": -10, "fov": 60},
    "farChase": {"pos": [0.0, 2.05, -7.366], "pitchDeg": -10, "fov": 60},
}


def lamp(name, source, material, colour, **more):
    return {"id": name, "source": source, "nodes": [], "materials": [material], "color": colour, **more}


# The lamps with a signal of their own; the head lamps and the tail ring are the game's own rules (car-headlights.ts)
LAMPS = [
    lamp("brake_blocks", "brake", "lc_brakelight_blocks", [6.0, 0.3, 0.2], lagUpS=0.02, lagDownS=0.05),
    lamp("rain_light", "rain_light", "lc_rain_light_lens", [5.0, 0.2, 0.15], blinkHz=4),
    lamp("hazard_ends", "hazard", "lc_hazard_ends", [5.0, 1.6, 0.1], blinkHz=1.5),
    lamp("side_markers", "headlights", "lc_side_marker", [2.4, 0.8, 0.05]),
]
# The paint is the livery's and the game's; every other material keeps the finish it was made with
PAINT = "body_paint_primary"


def moving_parts(wiper):
    """What moves by itself or on a switch. A node turns about an axis of its own frame"""
    def turn(name, kind, source, seconds, node, axis, degrees):
        return {"id": name, "kind": kind, "source": source, "durationS": seconds,
                "procedural": {"node": node, "axis": axis, "angleDeg": degrees}}

    return {
        "version": 1,
        "animations": [
            turn("wiper", "wiper", "always", 0.6, "WIPER", [0.0, 1.0, 0.0], wiper),
            turn("door_left", "door", "open_door", 0.9, "DOOR_L", [0.0, 1.0, 0.0], -62.0),
            turn("door_right", "door", "open_door", 0.9, "DOOR_R", [0.0, 1.0, 0.0], 62.0),
            turn("bonnet", "hood", "extra_b", 1.4, "BONNET", [1.0, 0.0, 0.0], -42.0),
        ],
        "emissives": LAMPS,
        "extraSwitches": [{"slot": "a", "name": "Doors", "defaultOn": False},
                          {"slot": "b", "name": "Bonnet", "defaultOn": False}],
        "windscreen": {"glassNodes": [], "glassMaterials": [], "wiperNodes": ["WIPER"], "bladeCount": 1,
                       "has3dWiperClip": False},
    }


class File:
    """A .glb, opened: `doc` is its tree, `blob` its numbers"""

    def __init__(self, path):
        raw = open(path, "rb").read()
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
        while len(self.blob) % 4:
            self.blob.append(0)
        data = numbers.tobytes()
        self.doc["bufferViews"].append({"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(data), "target": target})
        self.blob += data
        self.doc["accessors"].append({"bufferView": len(self.doc["bufferViews"]) - 1, "count": len(numbers), **about})
        return len(self.doc["accessors"]) - 1

    def add_indices(self, numbers):
        return self.add(numbers.astype(np.uint32), 34963, componentType=5125, type="SCALAR")

    def add_points(self, numbers):
        numbers = numbers.astype(np.float32)
        ends = {"min": numbers.min(axis=0).tolist(), "max": numbers.max(axis=0).tolist()}
        return self.add(numbers, 34962, componentType=5126, type=f"VEC{numbers.shape[1]}", **ends)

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


def hang(glb, node, hinge):
    """Puts a node under a hinge without moving it: the hinge's place is taken off its own"""
    n = glb.doc["nodes"][node]
    n["translation"] = [a - b for a, b in zip(n.get("translation", [0.0, 0.0, 0.0]), hinge)]


def arrange(glb):
    doc = glb.doc
    top = doc["scenes"][0]["nodes"]
    car = glb.node("CAR")
    notes = doc["nodes"][car]["extras"]

    loose = {i for i in top if i != car}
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
        doors[name] = glb.add_node(name, hung, hinge)
        loose -= set(hung)
    gone = {glb.node(part) for part in DOOR_PARTS}

    line_bonnet(glb)
    lid = [glb.node(part) for part in BONNET_PARTS]
    for n in lid:
        hang(glb, n, BONNET_HINGE)
    bonnet = glb.add_node("BONNET", lid, BONNET_HINGE)

    fixed = sorted(loose - axle - gone - set(lid))
    body = glb.add_node("BODY", [*fixed, *doors.values(), bonnet])
    doc["nodes"][car]["children"] = [body, *sorted(axle)]
    doc["scenes"][0]["nodes"] = [car]

    at = {c: doc["nodes"][glb.node(f"WHEEL_{c}")]["translation"] for c in CORNERS}
    end = {c: "F" if c.endswith("F") else "R" for c in CORNERS}
    turns = doc["nodes"][glb.node("WIPER")]["extras"]["wiper"]["turns"]
    notes.update({
        "wheelCentres": {f"WHEEL_{c}": [round(v, 5) for v in at[c]] for c in CORNERS},
        "tyreRadius": {c: TYRE[end[c]][0] for c in CORNERS},
        "tyreHalfWidth": {c: TYRE[end[c]][1] for c in CORNERS},
        "wheelbaseM": WHEELBASE,
        "trackWidthM": TRACK,
        "cameras": CAMERAS,
        "source": {"title": "LC-GT3", "author": "LibreCorsa", "license": "AGPL-3.0",
                   "note": "Modelled by scripts/cars/build_lc_gt3_v3.py"},
        "extFx": moving_parts(turns[-1]),
    })
    for m in doc["materials"]:
        if m["name"] != PAINT:
            m.setdefault("extras", {})["ownFinish"] = True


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
    meshes = sorted({n["mesh"] for n in doc["nodes"] if "mesh" in n})
    place = {old: new for new, old in enumerate(meshes)}
    doc["meshes"] = [doc["meshes"][i] for i in meshes]
    for n in doc["nodes"]:
        if "mesh" in n:
            n["mesh"] = place[n["mesh"]]


if __name__ == "__main__":
    main(*sys.argv[1:3])
