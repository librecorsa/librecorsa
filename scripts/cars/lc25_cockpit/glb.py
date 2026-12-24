"""Reads and writes an uncompressed GLB: the JSON, and each accessor as a numpy array."""
import json
import struct

import numpy as np

TYPES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
DTYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
CODES = {np.dtype(v): k for k, v in DTYPES.items()}


class Glb:
    def __init__(self, path):
        raw = open(path, "rb").read()
        size = struct.unpack_from("<I", raw, 12)[0]
        self.json = json.loads(raw[20:20 + size])
        self.bin = raw[20 + size + 8:]
        if "EXT_meshopt_compression" in self.json.get("extensionsUsed", []):
            raise SystemExit(f"{path} is compressed: unpack it first (scripts/cars/unpack-car-glb.mjs)")
        self.arrays = [self._read(a) for a in self.json["accessors"]]
        self.images = [self._view(im["bufferView"]) for im in self.json.get("images", [])]

    def _view(self, i):
        v = self.json["bufferViews"][i]
        return self.bin[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]

    def _read(self, a):
        v = self.json["bufferViews"][a["bufferView"]]
        n, dt = TYPES[a["type"]], np.dtype(DTYPES[a["componentType"]])
        start, stride = v.get("byteOffset", 0) + a.get("byteOffset", 0), v.get("byteStride") or n * dt.itemsize
        rows = np.lib.stride_tricks.as_strided(
            np.frombuffer(self.bin, np.uint8, (a["count"] - 1) * stride + n * dt.itemsize, start),
            (a["count"], n * dt.itemsize), (stride, 1))
        out = np.ascontiguousarray(rows).view(dt).reshape(a["count"], n)
        return (out[:, 0] if n == 1 else out).copy(), a.get("normalized", False)

    def node(self, name):
        return next(i for i, n in enumerate(self.json["nodes"]) if n.get("name") == name)

    def material(self, name):
        return next(i for i, m in enumerate(self.json["materials"]) if m.get("name") == name)

    def add(self, array, normalized=False):
        self.arrays.append((np.ascontiguousarray(array), normalized))
        return len(self.arrays) - 1

    def image(self, data, mime, name):
        self.images.append(data)
        self.json.setdefault("images", []).append({"mimeType": mime, "name": name})
        self.json.setdefault("samplers", []).append({"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497})
        self.json.setdefault("textures", []).append({"source": len(self.images) - 1, "sampler": len(self.json["samplers"]) - 1})
        return len(self.json["textures"]) - 1

    def write(self, path):
        """Only what a mesh still uses is written, one buffer view each"""
        g, used = self.json, {}
        for m in g["meshes"]:
            for p in m["primitives"]:
                for box, key in [(p, "indices")] + [(p["attributes"], k) for k in p["attributes"]]:
                    box[key] = used.setdefault(box[key], len(used))
        blob, views, accessors = bytearray(), [], []

        def view(data, **more):
            blob.extend(b"\0" * (-len(blob) % 4))
            views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), **more})
            blob.extend(data)
            return len(views) - 1

        indices = {p["indices"] for m in g["meshes"] for p in m["primitives"]}
        for old, new in sorted(used.items(), key=lambda kv: kv[1]):
            a, normalized = self.arrays[old]
            width = 1 if a.ndim == 1 else a.shape[1]
            step, data = a.dtype.itemsize * width, a
            if new not in indices and step % 4:                       # (a vertex attribute starts on a 4-byte step)
                data = np.zeros((len(a), (step + 3) // 4 * 4), np.uint8)
                data[:, :step] = a.reshape(len(a), -1).view(np.uint8).reshape(len(a), step)
                v = view(data.tobytes(), byteStride=data.shape[1], target=34962)
            else:
                v = view(data.tobytes(), target=34963 if new in indices else 34962)
            acc = {"bufferView": v, "componentType": CODES[a.dtype], "count": len(a),
                   "type": next(k for k, n in TYPES.items() if n == width)}
            if normalized:
                acc["normalized"] = True
            if width == 3 and a.dtype == np.float32:
                acc["min"], acc["max"] = a.min(0).tolist(), a.max(0).tolist()
            accessors.append(acc)
        for im, data in zip(g.get("images", []), self.images):
            im["bufferView"] = view(data)
        blob.extend(b"\0" * (-len(blob) % 4))
        g["accessors"], g["bufferViews"], g["buffers"] = accessors, views, [{"byteLength": len(blob)}]
        text = json.dumps(g, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)))
            f.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
            f.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
