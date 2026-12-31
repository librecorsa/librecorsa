"""Smaller numbers in the built GLB before it is compressed (every circuit under 30 MB). Nothing visible changes.
  python3 slim.py public/tracks/<id>/<id>.glb
Physics meshes: picture coordinates only where the game reads them (the bumps of kerbs, grass and gravel), points on a 1 mm grid (heights 1/4 mm; off the track 4 mm and 1 mm),
the kerbs' loose triangles joined at their corners. Drawn meshes: picture coordinates to 1/1024, none where there is no picture."""

import json, struct, sys
import numpy as np

C = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5122: "<i2", 5121: "u1", 5120: "i1"}
K = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def main(path):
    b = open(path, "rb").read()
    n = struct.unpack_from("<I", b, 12)[0]
    j = json.loads(b[20 : 20 + n])
    bin_ = bytearray(b[28 + n :])
    size0 = len(b)
    if "EXT_meshopt_compression" in j.get("extensionsUsed", []):
        sys.exit(f"{path} is compressed already")

    def arr(i):
        a = j["accessors"][i]
        v = j["bufferViews"][a["bufferView"]]
        w = K[a["type"]] * np.dtype(C[a["componentType"]]).itemsize
        st = v.get("byteStride") or w
        if st != w:
            o = v.get("byteOffset", 0) + a.get("byteOffset", 0)
            raw = np.frombuffer(bin_, "u1", st * (a["count"] - 1) + w, o)
            return (
                raw[(np.arange(a["count"])[:, None] * st + np.arange(w)).reshape(-1)]
                .copy()
                .view(C[a["componentType"]])
                .reshape(a["count"], -1)
            )
        return (
            np.frombuffer(bin_, C[a["componentType"]], a["count"] * K[a["type"]], v.get("byteOffset", 0) + a.get("byteOffset", 0))
            .reshape(a["count"], -1)
            .copy()
        )  # a copy: a live view would lock the buffer

    def new(x, typ, comp, target, mm=False):
        while len(bin_) % 4:
            bin_.append(0)
        w = x.shape[1] * x.itemsize if x.ndim == 2 else x.itemsize
        raw = x
        if target == 34962 and w % 4:
            raw = np.zeros((len(x), w + -w % 4), "u1")
            raw[:, :w] = np.ascontiguousarray(x).view("u1").reshape(len(x), w)  # corners start on 4 bytes
        j["bufferViews"].append(
            {
                "buffer": 0,
                "byteOffset": len(bin_),
                "byteLength": raw.nbytes,
                "target": target,
                **({"byteStride": raw.shape[1]} if raw is not x else {}),
            }
        )
        bin_.extend(raw.tobytes())
        a = {"bufferView": len(j["bufferViews"]) - 1, "componentType": comp, "count": len(x), "type": typ}
        if mm:
            a["min"], a["max"] = x.min(0).tolist(), x.max(0).tolist()
        j["accessors"].append(a)
        return len(j["accessors"]) - 1

    def textured(m):
        def walk(o):
            return any(k.endswith("Texture") or (isinstance(v, dict) and walk(v)) for k, v in o.items())

        return walk(m)

    # the game lays its own close-up ground detail over every surface whose material's NAME sounds like one (surface-detail.ts):
    # its random quarter turns showed as rings on the grass and fish scales on the road in a low sun. Our tiles carry their own grain,
    # so the drawn surfaces get names it leaves alone; the wet look (trackside-wet.ts) still knows them ("Road", "Ground")
    for m in j["materials"]:
        nm_ = m.get("name", "")
        for a_, b_ in (
            ("Asphalt", "RoadTop"),
            ("Concrete", "Hardpave"),
            ("Gravel", "Ground_Stones"),
            ("Grass", "Ground_Green"),
            ("Paint_Runoff", "Paint_Outer"),
        ):
            if nm_.startswith(a_):
                m["name"] = b_ + nm_[len(a_) :].replace("field", "er").replace("Runoff", "Outer").replace("Lawn", "Mown")
                break
        (m.get("extras") or {}).pop("groundDetail", None)
    has = [textured(m) for m in j["materials"]]
    made, flat = {}, 0

    def once(key, make):
        if key not in made:
            made[key] = new(make(), "VEC2", 5126, 34962)
        return made[key]

    # small neighbouring pieces of one material become one: every piece costs ~1.5 KB of file header and a draw call. Not the thin layers
    # (lines, kerb paint): 16-bit points over twice the size are twice as coarse (4.6 mm)
    import re, collections

    sets, gone = collections.defaultdict(list), set()
    for ni, nd in enumerate(j["nodes"]):
        g = re.match(r"(.*)\.t(-?\d+)_(-?\d+)$", nd.get("name") or "")
        ex = nd.get("extras") or {}
        if (
            not g
            or "mesh" not in nd
            or nd.get("children")
            or any(k in nd for k in ("matrix", "translation", "rotation", "scale"))
            or ex.get("surface")
            or ex.get("collider")
            or ex.get("hidden")
            or g[1].startswith(("Deco", "Kerb", "Phys", "Track", "Tyre", "Mark"))
            or g[1].startswith("Paint")
            and (not g[1].startswith("Paint_Runoff") or "_Art_" in g[1])
        ):
            continue
        pr = j["meshes"][nd["mesh"]]["primitives"]
        if len(pr) == 1 and "indices" in pr[0]:
            sets[
                g[1],
                int(g[2]) // 2,
                int(g[3]) // 2,
                pr[0].get("material"),
                tuple(sorted(pr[0]["attributes"])),
                json.dumps(ex, sort_keys=True),
            ].append(ni)
    for (nm, kx, ky, *_), L in sets.items():
        P_ = [j["meshes"][j["nodes"][i]["mesh"]]["primitives"][0] for i in L]
        t_ = sum(j["accessors"][p["indices"]]["count"] // 3 for p in P_)
        if len(L) < 2 or t_ >= (1200 if nm.startswith("Barrier") else 700 if nm.startswith("Paint") else 4000):
            continue
        o = np.cumsum([0] + [j["accessors"][p["attributes"]["POSITION"]]["count"] for p in P_])
        q = P_[0]
        at = {}
        for a in q["attributes"]:
            A0 = j["accessors"][q["attributes"][a]]
            if any(
                j["accessors"][p["attributes"][a]]["componentType"] != A0["componentType"]
                or j["accessors"][p["attributes"][a]]["type"] != A0["type"]
                for p in P_
            ):
                break
            at[a] = new(np.concatenate([arr(p["attributes"][a]) for p in P_]), A0["type"], A0["componentType"], 34962, a == "POSITION")
            if A0.get("normalized"):
                j["accessors"][at[a]]["normalized"] = True
        if len(at) < len(q["attributes"]):
            continue
        I = np.concatenate([arr(p["indices"]).astype("<u4") + k for p, k in zip(P_, o)]).reshape(-1)
        q["attributes"] = at
        q["indices"] = new(I.astype("<u4"), "SCALAR", 5125, 34963)
        j["nodes"][L[0]]["name"] = f"{nm}.t{kx * 2}_{ky * 2}"
        gone.update(L[1:])
    if gone:
        keep = [i for i in range(len(j["nodes"])) if i not in gone]
        at = {o_: n_ for n_, o_ in enumerate(keep)}
        j["nodes"] = [j["nodes"][i] for i in keep]
        for h in j["nodes"] + j["scenes"]:
            for k in ("children", "nodes"):
                if k in h:
                    h[k] = [at[i] for i in h[k] if i in at]
        live = sorted({nd["mesh"] for nd in j["nodes"] if "mesh" in nd})
        at = {o_: n_ for n_, o_ in enumerate(live)}
        j["meshes"] = [j["meshes"][i] for i in live]  # the shapes nobody shows any more
        for nd in j["nodes"]:
            if "mesh" in nd:
                nd["mesh"] = at[nd["mesh"]]
        print(f"  slim: {len(gone)} small pieces joined to their neighbours, {len(j['nodes'])} left")
    kind = {}
    for nd in j["nodes"]:
        if "mesh" in nd:
            kind.setdefault(nd["mesh"], nd)
    for mi, nd in kind.items():
        nm, ex = nd.get("name", ""), nd.get("extras") or {}
        phys = bool(ex.get("surface") or ex.get("collider") or ex.get("hidden")) or nm.startswith(
            ("Track_Collider", "Track_Surface", "Phys_")
        )
        for p in j["meshes"][mi]["primitives"]:
            A = p["attributes"]
            uv = A.get("TEXCOORD_0")
            if uv is not None:
                mode = (
                    ("ripple" if any(k in nm for k in ("Kerb", "Grass", "Gravel")) else "none")
                    if phys
                    else ("draw" if p.get("material") is not None and has[p["material"]] else "none")
                )
                g_ = 128.0 if phys and "Kerb" not in nm else 1024.0
                if mode == "none":
                    c = j["accessors"][uv]["count"]
                    A["TEXCOORD_0"] = once(("zero", c), lambda: np.zeros((c, 2), "<f4"))
                    flat += 1
                else:
                    A["TEXCOORD_0"] = once(("uv", uv), lambda: (np.round(arr(uv) * g_) / g_).astype("<f4"))
            if not phys:
                continue
            q = (
                np.array([1024.0, 4096.0, 1024.0])
                if nm.startswith("Track_") or "Kerb" in nm or "Pit" in nm
                else np.array([256.0, 1024.0, 256.0])
            )
            P = (np.round(arr(A["POSITION"]) * q) / q).astype("<f4")
            if nm == "Track_Surface_Kerb":
                U = arr(A["TEXCOORD_0"])
                N = arr(A["NORMAL"])
                I = arr(p["indices"]).reshape(-1) if "indices" in p else np.arange(len(P))
                Q, first, inv = np.unique(np.c_[P, np.round(U, 4)], axis=0, return_index=True, return_inverse=True)
                p["indices"] = new(inv.reshape(-1)[I].astype("<u4"), "SCALAR", 5125, 34963)
                A["TEXCOORD_0"] = new(U[first].astype("<f4"), "VEC2", 5126, 34962)
                A["NORMAL"] = new(N[first].astype("<f4"), "VEC3", 5126, 34962)
                print(f"  slim: kerbs {len(P)} -> {len(first)} points")
                P = P[first]
            A["POSITION"] = new(P, "VEC3", 5126, 34962, True)
    j["buffers"][0]["byteLength"] = len(bin_)
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    bin_ += b"\0" * (-len(bin_) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(bin_)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A))
        f.write(js)
        f.write(struct.pack("<II", len(bin_), 0x004E4942))
        f.write(bin_)
    print(f"slim: {flat} meshes without a picture lose their picture coordinates")


if __name__ == "__main__":
    main(sys.argv[1])
