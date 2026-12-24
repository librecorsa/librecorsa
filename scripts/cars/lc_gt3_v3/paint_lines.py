"""
The body's own lines, for a livery to follow: the crest that runs from the nose over the wheels to the tail, the flank's crease, the oval in
the nose, the ring at the back, the shut lines. They come from the form itself, so a livery stays on them if the body changes.

These modules also build meshes and ask for Blender; here only their numbers are wanted, so an empty module stands in for it.
"""
import sys
import types

import numpy as np
from scipy.spatial import cKDTree

sys.modules.setdefault("bpy", types.ModuleType("bpy"))

import form as F  # noqa: E402
import front  # noqa: E402
import intake  # noqa: E402
import panels  # noqa: E402
import rear_lamp  # noqa: E402

BODY, DOOR = panels.BASE, panels.DOOR


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def dense(P, h=0.002, closed=False):
    """A line's points h apart"""
    P = np.asarray(P, float)
    if closed:
        P = np.concatenate([P, P[:1]])
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, s[-1], max(int(s[-1] / h), 2) + 1)
    return np.stack([np.interp(t, s, P[:, i]) for i in range(3)], 1)


def crest():
    """The middle of the shoulder on the car's left, from the nose's middle over the wheels to the tail's middle"""
    s = np.linspace(0.0, F.RIM.TOTAL, 700)
    return dense(F.crest(BODY, F.RIM, s, 0.0))


def crease(y0=-1.0, y1=0.95):
    """The line the flank is cut in under, on the left"""
    y = np.linspace(y0, y1, 300)
    return dense(F.land(DOOR, F.SIDEV, np.stack([y, F.CREASE(y)], 1)))


def oval(d=0.0):
    """The outline of the oval in the nose, drawn in by d, all the way round"""
    return dense(intake.on_front(intake.oval_at(d)), closed=True)


def ring():
    """The outline of the rear lamp, all the way round"""
    return dense(F.land(BODY, F.REARV, panels.bezel_flat(*rear_lamp.BEZEL, n=400)), closed=True)


def shut():
    return panels.shut_lines(front)


class Follow:
    """A line on the skin: for places on the car, how far beside it they lie (metres; above 0 on the side that `over`, a direction for each
    point of the line or one for all, points to) and how far along it"""

    def __init__(self, line, over, h=0.002):
        self.line = dense(line, h)
        self.t = unit(np.gradient(self.line, axis=0))
        self.over = np.broadcast_to(np.asarray(over, float), self.line.shape) if np.ndim(over) < 2 else np.stack(
            [np.interp(np.linspace(0, 1, len(self.line)), np.linspace(0, 1, len(over)), np.asarray(over)[:, i]) for i in range(3)], 1)
        self.s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(self.line, axis=0), axis=1))]
        self.tree = cKDTree(self.line)

    def __call__(self, P, reach=np.inf):
        """(beside, along) for each place; beside is inf past `reach`"""
        gap, k = self.tree.query(P, distance_upper_bound=reach, workers=2)
        ok = k < len(self.line)
        k = np.where(ok, k, 0)
        d = P - self.line[k]
        a = (d * self.t[k]).sum(1)
        across = d - a[:, None] * self.t[k]
        beside = np.linalg.norm(across, axis=1) * np.sign((across * self.over[k]).sum(1))
        return np.where(ok, beside, np.inf).astype(np.float32), (self.s[k] + a).astype(np.float32)


def crest_follow():
    """The crest with "over" meaning on top of the car, for places on its left half (give |x|)"""
    line = crest()
    out = BODY.normal(line)
    side = unit(out * [1, 1, 0])
    return Follow(line, np.array([0, 0, 1.0]) - side)
