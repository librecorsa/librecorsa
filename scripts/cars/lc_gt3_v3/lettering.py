"""
My own lettering, drawn as strokes: each letter is a few straight lines on a cell one unit high, with cut corners. Used for
the invented names on the tyres and the brakes and the cockpit's legends, painted into a picture (paint) or laid on a part as thin ribbons (ribbons).
"""
import math

import numpy as np

from smooth import unit

_BOWL = [(0, 0), (0, 1), (0.6, 1), (0.8, 0.8), (0.8, 0.2), (0.6, 0), (0, 0)]
_ROUND = [(0.2, 0), (0, 0.2), (0, 0.8), (0.2, 1), (0.6, 1), (0.8, 0.8), (0.8, 0.2), (0.6, 0), (0.2, 0)]
GLYPHS = {          # letter: (width, strokes)
    "A": (0.8, [[(0, 0), (0, 0.76), (0.24, 1), (0.56, 1), (0.8, 0.76), (0.8, 0)], [(0, 0.36), (0.8, 0.36)]]),
    "B": (0.8, [[(0, 0), (0, 1), (0.56, 1), (0.74, 0.86), (0.74, 0.66), (0.58, 0.52), (0, 0.52)], [(0.58, 0.52), (0.8, 0.36), (0.8, 0.16), (0.62, 0), (0, 0)]]),
    "C": (0.8, [[(0.8, 1), (0.2, 1), (0, 0.8), (0, 0.2), (0.2, 0), (0.8, 0)]]),
    "D": (0.8, [_BOWL]),
    "E": (0.7, [[(0.7, 1), (0, 1), (0, 0), (0.7, 0)], [(0, 0.5), (0.6, 0.5)]]),
    "F": (0.7, [[(0.7, 1), (0, 1), (0, 0)], [(0, 0.5), (0.58, 0.5)]]),
    "G": (0.8, [[(0.8, 1), (0.2, 1), (0, 0.8), (0, 0.2), (0.2, 0), (0.8, 0), (0.8, 0.48), (0.45, 0.48)]]),
    "H": (0.8, [[(0, 0), (0, 1)], [(0.8, 0), (0.8, 1)], [(0, 0.5), (0.8, 0.5)]]),
    "I": (0.0, [[(0, 0), (0, 1)]]),
    "J": (0.7, [[(0.7, 1), (0.7, 0.2), (0.5, 0), (0.2, 0), (0, 0.2)]]),
    "K": (0.75, [[(0, 0), (0, 1)], [(0.75, 1), (0.12, 0.5), (0.75, 0)]]),
    "L": (0.65, [[(0, 1), (0, 0), (0.65, 0)]]),
    "M": (1.0, [[(0, 0), (0, 1), (0.5, 0.35), (1, 1), (1, 0)]]),
    "N": (0.8, [[(0, 0), (0, 1), (0.8, 0), (0.8, 1)]]),
    "O": (0.8, [_ROUND]),
    "P": (0.8, [[(0, 0), (0, 1), (0.6, 1), (0.8, 0.82), (0.8, 0.6), (0.6, 0.42), (0, 0.42)]]),
    "Q": (0.8, [_ROUND, [(0.48, 0.32), (0.86, -0.06)]]),
    "R": (0.8, [[(0, 0), (0, 1), (0.6, 1), (0.8, 0.82), (0.8, 0.6), (0.6, 0.42), (0, 0.42)], [(0.42, 0.42), (0.8, 0)]]),
    "S": (0.8, [[(0.8, 1), (0.2, 1), (0, 0.84), (0, 0.66), (0.18, 0.5), (0.62, 0.5), (0.8, 0.34), (0.8, 0.16), (0.6, 0), (0, 0)]]),
    "T": (0.84, [[(0, 1), (0.84, 1)], [(0.42, 1), (0.42, 0)]]),
    "U": (0.8, [[(0, 1), (0, 0.2), (0.2, 0), (0.6, 0), (0.8, 0.2), (0.8, 1)]]),
    "V": (0.84, [[(0, 1), (0.42, 0), (0.84, 1)]]),
    "W": (1.16, [[(0, 1), (0.28, 0), (0.58, 0.72), (0.88, 0), (1.16, 1)]]),
    "X": (0.8, [[(0, 0), (0.8, 1)], [(0, 1), (0.8, 0)]]),
    "Y": (0.84, [[(0, 1), (0.42, 0.48), (0.84, 1)], [(0.42, 0.48), (0.42, 0)]]),
    "Z": (0.8, [[(0, 1), (0.8, 1), (0, 0), (0.8, 0)]]),
    "0": (0.7, [[(x * 0.875, y) for x, y in _ROUND]]),
    "1": (0.25, [[(0, 0.8), (0.25, 1), (0.25, 0)]]),
    "2": (0.7, [[(0, 1), (0.5, 1), (0.7, 0.82), (0.7, 0.6), (0, 0), (0.7, 0)]]),
    "3": (0.7, [[(0, 1), (0.7, 1), (0.35, 0.58), (0.55, 0.58), (0.7, 0.42), (0.7, 0.18), (0.5, 0), (0, 0)]]),
    "4": (0.7, [[(0.5, 0), (0.5, 1), (0, 0.3), (0.7, 0.3)]]),
    "5": (0.7, [[(0.7, 1), (0, 1), (0, 0.56), (0.5, 0.56), (0.7, 0.4), (0.7, 0.18), (0.5, 0), (0, 0)]]),
    "6": (0.7, [[(0.65, 1), (0.2, 1), (0, 0.8), (0, 0.2), (0.2, 0), (0.5, 0), (0.7, 0.18), (0.7, 0.38), (0.5, 0.55), (0, 0.55)]]),
    "7": (0.7, [[(0, 1), (0.7, 1), (0.25, 0)]]),
    "8": (0.7, [[(0.18, 0.53), (0.04, 0.66), (0.04, 0.87), (0.18, 1), (0.52, 1), (0.66, 0.87), (0.66, 0.66), (0.52, 0.53), (0.18, 0.53)],
                [(0.18, 0.53), (0, 0.36), (0, 0.17), (0.18, 0), (0.52, 0), (0.7, 0.17), (0.7, 0.36), (0.52, 0.53)]]),
    "9": (0.7, [[(0.05, 0), (0.5, 0), (0.7, 0.2), (0.7, 0.8), (0.5, 1), (0.2, 1), (0, 0.82), (0, 0.62), (0.2, 0.45), (0.7, 0.45)]]),
    "+": (0.6, [[(0, 0.5), (0.6, 0.5)], [(0.3, 0.2), (0.3, 0.8)]]),
    "/": (0.45, [[(0, 0), (0.45, 1)]]),
    "-": (0.4, [[(0, 0.5), (0.4, 0.5)]]),
    ".": (0.0, [[(0, 0), (0, 0.06)]]),
    ":": (0.0, [[(0, 0.18), (0, 0.24)], [(0, 0.72), (0, 0.78)]]),
    ">": (0.5, [[(0, 0.15), (0.5, 0.5), (0, 0.85)]]),
    " ": (0.3, []),
}


def strokes(text, size, stroke=0.2, gap=0.24, lean=0.0):
    """The text's lines in metres, centred on 0, its letters `size` high over the outside of their strokes"""
    k = size * (1 - stroke)
    x, out = 0.0, []
    for c in text:
        w, lines = GLYPHS[c]
        out += [np.array([(x + a + lean * b, b) for a, b in line]) for line in lines]
        x += w + stroke + gap
    x -= stroke + gap
    return [(line - [x / 2 + lean / 2, 0.5]) * k for line in out], x * k + size * stroke


def paint(shape, texel, lines, width, at=(0.0, 0.0)):
    """How far inside the strokes each texel of a picture lies, as cover 0..1. `texel`: metres per column and per row;
    `at`: the text's centre in metres from the picture's middle"""
    h, w = shape
    out = np.zeros(shape, np.float32)
    X, Y = (np.arange(w) + 0.5 - w / 2) * texel[0] - at[0], (np.arange(h) + 0.5 - h / 2) * texel[1] - at[1]
    soft = max(texel)
    for line in lines:
        for a, b in zip(line[:-1], line[1:]):
            r = width / 2 + 2 * soft
            i0, i1 = np.searchsorted(X, [min(a[0], b[0]) - r, max(a[0], b[0]) + r])
            j0, j1 = np.searchsorted(Y, [min(a[1], b[1]) - r, max(a[1], b[1]) + r])
            if i1 <= i0 or j1 <= j0:
                continue
            x, y = np.meshgrid(X[i0:i1], Y[j0:j1])
            d = b - a
            # the strokes end square: past an end only the cut corners of a joint are filled
            t = ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d @ d)
            L = np.linalg.norm(d)
            side = np.abs((x - a[0]) * d[1] - (y - a[1]) * d[0]) / L
            over = np.maximum(np.maximum(-t, t - 1) * L, 0)
            dist = np.maximum(side, over) + 0.41 * np.minimum(side, over)
            c = np.clip((width / 2 - dist) / soft + 0.5, 0, 1)
            out[j0:j1, i0:i1] = np.maximum(out[j0:j1, i0:i1], c)
    return out


def ribbons(part, lines, width, embed, material, normal=None):
    """The strokes as flat ribbons with mitred corners; `embed` puts flat points (n, 2) on the part"""
    for L in lines:
        shut = np.linalg.norm(L[0] - L[-1]) < 1e-9
        d = unit(np.diff(L, axis=0))
        n = np.stack([-d[:, 1], d[:, 0]], 1)
        a = np.concatenate([n[-1:] if shut else n[:1], n])
        b = np.concatenate([n, n[:1] if shut else n[-1:]])
        m = unit(a + b)
        m = m / np.maximum((m * a).sum(1, keepdims=True), 0.5)
        p = L.copy()
        if not shut:
            p[0], p[-1] = L[0] - d[0] * width / 2, L[-1] + d[-1] * width / 2
        Q = np.concatenate([p + m * width / 2, p - m * width / 2])
        k, i = len(L), np.arange(len(L) - 1)
        V = embed(Q)
        T = np.concatenate([np.stack([i, i + k, i + k + 1], 1), np.stack([i, i + k + 1, i + 1], 1)])
        N = np.tile(np.asarray(normal, float), (len(V), 1)) if normal is not None else None
        if N is None:
            e = 1e-4
            N = unit(np.cross(embed(Q + [e, 0]) - V, embed(Q + [0, e]) - V))
        f = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
        T = np.where(((f * N[T].mean(1)).sum(1) < 0)[:, None], T[:, ::-1], T)
        part.add(V, N, T, material)
    return part


def heights_to_normals(h, texel):
    """A normal map (0..1, green up) from a height field in metres"""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * texel[0])
    dy = np.gradient(h, axis=0) / texel[1] if np.isscalar(texel[1]) else np.gradient(h, axis=0) / texel[1][:, None]
    n = np.stack([-dx, -dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5


def turn(deg):
    """The matrix of a turn about the axle (x)"""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
