"""How much of the sky each vertex sees past the car (`_OCCLUSION`): the body's recipe (port_lc25_body.mjs), with rays"""
import numpy as np
from trimesh import Trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector

from shapes import unit

RAYS = 96


class Ray:
    def __init__(self, pos, tri):
        self.mesh = RayMeshIntersector(Trimesh(pos, tri, process=False))

    def first(self, o, d):
        """The distance to the first thing hit, infinite where there is none"""
        out = np.full(len(o), np.inf)
        l, i, _ = self.mesh.intersects_location(o, d, multiple_hits=False)
        out[i] = np.linalg.norm(l - o[i], axis=1)
        return out

    def down(self, o):
        d = self.first(o, np.tile([0.0, -1, 0], (len(o), 1)))
        return np.where(np.isfinite(d), o[:, 1] - np.where(np.isfinite(d), d, 0), np.nan)


def occlusion(ray, pos, nrm, reach=.30, floor=.22, lift=.012):
    """0-255 per vertex. `lift`: how far off the surface the rays start"""
    i = np.arange(RAYS)
    r, phi = np.sqrt((i + .5) / RAYS), i * np.pi * (3 - np.sqrt(5))
    fan = np.stack([r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - r * r)], 1)
    n = unit(nrm)
    u = unit(np.where(np.abs(n[:, 1:2]) > .9, np.cross(n, [1.0, 0, 0]), np.cross(n, [0, 1.0, 0])))
    w = np.cross(n, u)
    dark = np.zeros(len(pos))
    for a, b, c in fan:
        d = u * a + w * b + n * c
        o = pos + n * lift
        t = ray.first(o, d)
        ground = np.where(d[:, 1] < -1e-6, -o[:, 1] / np.minimum(d[:, 1], -1e-6), np.inf)
        t = np.minimum(t, np.maximum(ground, 0))
        dark += np.clip(1 - t / reach, 0, 1)
    return np.round(255 * np.maximum(floor, 1 - dark / RAYS)).astype(np.uint8)
