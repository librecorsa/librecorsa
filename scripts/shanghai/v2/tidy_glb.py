"""Shorter file headers after packing (every circuit under 30 MB): numbers written with the digits a 32-bit float has, no
default values, no repeated names; a picture that is in the file twice (gantries and boards share their artwork) is kept once: the venue
split wants every picture unique. The data itself is untouched.   python3 tidy_glb.py file.glb [...]"""

import json, struct, sys
import numpy as np


def short(o):
    if isinstance(o, float):
        return int(o) if o == int(o) and abs(o) < 1e15 else float(np.format_float_positional(np.float32(o), unique=True, trim="-"))
    if isinstance(o, dict):
        return {k: short(v) for k, v in o.items()}
    return [short(v) for v in o] if isinstance(o, list) else o


def once(j, rest):
    """each picture once: textures point at the first copy, the others and their bytes go"""
    bn = struct.unpack_from("<I", rest, 0)[0]
    B = rest[8 : 8 + bn]
    V = j["bufferViews"]
    first, to, drop = {}, {}, set()
    for i, im in enumerate(j.get("images", [])):
        if "bufferView" not in im:
            to[i] = i
            continue
        v = V[im["bufferView"]]
        o = v.get("byteOffset", 0)
        to[i] = first.setdefault((im.get("mimeType"), B[o : o + v["byteLength"]]), i)
        if to[i] != i:
            drop.add(im["bufferView"])
    if not drop:
        return rest
    assert not any(a.get("bufferView") in drop or "sparse" in a for a in j["accessors"]) and not any(
        im.get("bufferView") in drop for i, im in enumerate(j["images"]) if to[i] == i
    )
    left = [i for i in to if to[i] == i]
    new = {i: k for k, i in enumerate(left)}
    for t in j["textures"]:
        for d in [t] + list(t.get("extensions", {}).values()):
            if "source" in d:
                d["source"] = new[to[d["source"]]]
    j["images"] = [j["images"][i] for i in left]
    keep = [i for i in range(len(V)) if i not in drop]
    at = {i: k for k, i in enumerate(keep)}
    for a in j["accessors"] + j["images"]:
        if "bufferView" in a:
            a["bufferView"] = at[a["bufferView"]]
    j["bufferViews"] = V = [V[i] for i in keep]
    out = bytearray()  # the bytes again without them, in the order they were
    for d in sorted(
        [d for v in V for d in [v] + list(v.get("extensions", {}).values()) if d.get("buffer", 0) == 0],
        key=lambda d: d.get("byteOffset", 0),
    ):
        o = d.get("byteOffset", 0)
        out += b"\0" * (-len(out) % 16)
        d["byteOffset"] = len(out)
        out += B[o : o + d["byteLength"]]
    out += b"\0" * (-len(out) % 4)
    j["buffers"][0]["byteLength"] = len(out)
    print(f"  {len(to) - len(left)} pictures were in the file twice")
    return struct.pack("<II", len(out), 0x004E4942) + bytes(out)


for f in sys.argv[1:]:
    b = open(f, "rb").read()
    n = struct.unpack_from("<I", b, 12)[0]
    j = json.loads(b[20 : 20 + n])
    rest = once(j, b[20 + n :])
    for a in j.get("accessors", []):
        if not a.get("normalized"):
            a.pop("normalized", None)
        if not a.get("byteOffset"):
            a.pop("byteOffset", None)
    for v in j.get("bufferViews", []):
        v.pop("target", None)
    for nd in j["nodes"]:  # a tile (Asphalt_GP.t-4_2) goes by its surface's name, as the game looks it up; its loader numbers the repeats
        e = nd.get("extras", {})
        if e.get("name") and nd.get("name", "").startswith(e["name"]):
            nd["name"] = e.pop("name")
            if not e:
                nd.pop("extras")
    used = {}
    for nd in j["nodes"]:
        if "mesh" in nd:
            used.setdefault(nd["mesh"], []).append(nd)
    for i, m in enumerate(j.get("meshes", [])):
        for p in m["primitives"]:
            p.pop("mode", None) if p.get("mode") == 4 else None
        if m.get("name") and used.get(i) and all(nd.get("name") == m["name"] for nd in used[i]):
            m.pop("name")
    j["nodes"], j["accessors"] = short(j["nodes"]), short(j["accessors"])
    js = json.dumps(j, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    open(f, "wb").write(struct.pack("<III", 0x46546C67, 2, 20 + len(js) + len(rest)) + struct.pack("<II", len(js), 0x4E4F534A) + js + rest)
    print(f"tidy: {f.split('/')[-1]} header {n / 1e6:.2f} -> {len(js) / 1e6:.2f} MB, file {(20 + len(js) + len(rest)) / 1e6:.2f} MB")
