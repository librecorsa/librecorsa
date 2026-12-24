"""Where the cockpit's opening is cut in the body, and the cut itself. The body came with a shallow painted dish for a cockpit:
everything in it below a painted lip goes."""
import numpy as np
from scipy.ndimage import gaussian_filter1d

MID_Z = 0.12                        # the opening is followed round this point of the car's centre line


def lip(z):
    """How far the paint turns down into the cockpit: hardly at all behind the driver, where the lip faces forward and would
    take the livery's front view"""
    return np.interp(z, [-.24, -.16], [.0045, .016])


class Rim:
    def __init__(self, ray):
        """`ray`: the body's outer shell, for looking down on it"""
        n = 720
        self.angle = np.linspace(-np.pi, np.pi, n, endpoint=False)
        r = np.arange(.10, .50, .0005)
        out = np.stack([np.cos(self.angle), np.sin(self.angle)], 1)          # (x, z)
        o = np.empty((n, len(r), 3))
        o[..., 0], o[..., 1], o[..., 2] = out[:, :1] * r, .82, MID_Z + out[:, 1:] * r
        y = ray.down(o.reshape(-1, 3)).reshape(n, len(r))
        first = np.argmax(y > .64, axis=1)
        crest = np.array([np.nanmax(y[i, f:f + 80]) if .82 > np.sin(self.angle[i]) > -.5 else np.nanmax(y[i, f:f + 60]) for i, f in enumerate(first)])
        high = np.sin(self.angle) < -.5                                     # (behind the driver the wall leans back: up to its top)
        first = np.where(high, np.argmax(y > (crest - .020)[:, None], axis=1), first)
        self.r = gaussian_filter1d(r[first], 2, mode="wrap")
        top = np.array([np.nanmax(y[i, f:f + 24]) for i, f in enumerate(first)])
        half = (n // 2 - np.arange(n)) % n                                   # (the same angle on the car's other side)
        self.r = (self.r + self.r[half]) / 2
        self.top = gaussian_filter1d((top + top[half]) / 2, 5, mode="wrap")

        self.ray = ray

    def coaming(self, x, z):
        """The body's height at a point beside the opening"""
        x, z = np.broadcast_arrays(np.asarray(x, float), np.asarray(z, float))
        return self.ray.down(np.stack([x.ravel(), np.full(x.size, .82), z.ravel()], 1)).reshape(x.shape)

    def at(self, x, z):
        a = np.arctan2(np.asarray(z) - MID_Z, x)
        look = lambda v: np.interp(a, np.r_[self.angle, np.pi], np.r_[v, v[0]])
        return look(self.r), look(self.top)

    def ring(self, n):
        """`n` points round the opening: (x, z, outward x, outward z, the rim's height)"""
        a = np.linspace(-np.pi, np.pi, 1440, endpoint=False)
        r = np.interp(a, np.r_[self.angle, np.pi], np.r_[self.r, self.r[0]])
        p = np.stack([r * np.cos(a), MID_Z + r * np.sin(a)], 1)
        q = np.vstack([p, p[:1]])
        s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]
        w = np.linspace(0, s[-1], n, endpoint=False)
        p = np.stack([np.interp(w, s, q[:, k]) for k in range(2)], 1)
        t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
        out = np.stack([t[:, 1], -t[:, 0]], 1)
        out /= np.linalg.norm(out, axis=1, keepdims=True)
        out *= np.sign((out * (p - [0, MID_Z])).sum(1, keepdims=True))
        return p, out, self.at(p[:, 0], p[:, 1])[1]

    def cut(self, pos, attrs, tri):
        """The triangles outside the dish, those across its edge cut along it. `attrs`: per-corner arrays cut with the positions"""
        r = np.hypot(pos[:, 0], pos[:, 2] - MID_Z)
        rim, top = self.at(pos[:, 0], pos[:, 2])
        edge = top - lip(pos[:, 2])
        inside = (r < rim + .004) & (pos[:, 1] > .47) & (pos[:, 1] < top + .01)
        f = np.where(inside, pos[:, 1] - edge, np.maximum(pos[:, 1] - edge, .001) + 1.0)
        dish = inside[tri].any(1) & (np.where(inside, f, 1)[tri] < 0).any(1) & (r[tri] < rim[tri] + .02).all(1) & (pos[tri][..., 1] > .47).all(1)
        keep, data = [tri[~dish]], [pos, *attrs]
        h = pos[:, 1] - edge
        added, base = [[] for _ in data], len(pos)
        for t in tri[dish]:
            up = h[t] >= 0
            if up.all():
                keep.append(t[None])
                continue
            if not up.any():
                continue
            k = int(np.argmax(up)) if up.sum() == 1 else int(np.argmin(up))
            a, b, c = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            new = []
            for q in (b, c):
                w = h[a] / (h[a] - h[q])
                for store, src in zip(added, data):
                    store.append(src[a] * (1 - w) + src[q] * w)
                new.append(base)
                base += 1
            keep.append(np.array([[a, new[0], new[1]]]) if up.sum() == 1 else np.array([[new[0], b, c], [new[0], c, new[1]]]))
        out = [np.concatenate([d.astype(float), np.array(a, float).reshape(-1, *d.shape[1:])]) for d, a in zip(data, added)]
        tri = np.vstack(keep)
        used, tri = np.unique(tri, return_inverse=True)
        return out[0][used], [a[used] for a in out[1:]], tri.reshape(-1, 3), int(dish.sum())
