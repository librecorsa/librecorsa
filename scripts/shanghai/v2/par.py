"""The ground's height for build3d.py: on helper processes (Python code in threads only waits for itself), and remembered in blocks of
BLOCK m: a block whose points and whose ground are the same as in an earlier build is not worked out again."""

import atexit
import hashlib
import multiprocessing as mp
import os
import pickle

import numpy as np

import memo

_S = {}
BLOCK, PROBE = 64.0, 4.0


def _slice(P):
    return _S["f"](P)


def _run(P):
    f = _S["f"]
    if len(P) < 4000:
        return f(P)
    if "pool" not in _S:
        _S["pool"] = mp.get_context("fork").Pool(min(8, len(os.sched_getaffinity(0))))
        atexit.register(_S["pool"].terminate)
    return np.concatenate(_S["pool"].map(_slice, np.array_split(P, min(32, len(P) // 2000 + 1)), chunksize=1))


def _signs(B):
    """each block's ground, told by its height at a point every PROBE m (0.7 m beyond the block too)"""
    new = [b for b in map(tuple, B.tolist()) if b not in _S["sign"]]
    if new:
        t = np.linspace(-0.7, BLOCK + 0.7, int(BLOCK / PROBE) + 1)
        X, Y = np.meshgrid(t, t)
        g = np.c_[X.ravel(), Y.ravel()]
        H = _run((np.array(new, float)[:, None, :] * BLOCK + g[None]).reshape(-1, 2)).reshape(len(new), -1)
        for b, h in zip(new, H):
            _S["sign"][b] = hashlib.blake2b(h.tobytes() + _S["base"], digest_size=16).digest()


def many(f, base=()):
    """f(points): every point's answer must depend on that point alone; base = what else f is made from (its source, lines with a step in the ground)"""
    f(np.zeros((1, 2)))
    _S.update(f=f, sign={}, base=memo.key(*base).encode(), used={})  # what it loads on first use, once, before the helpers start
    P_ = memo.DIR / "heights.pkl"
    _S["old"] = {}
    if memo.ON:
        try:
            _S["old"] = pickle.loads(P_.read_bytes())
        except (OSError, EOFError, pickle.UnpicklingError):
            pass
        pid = os.getpid()

        def save():
            if os.getpid() != pid:
                return
            n, D = 0, {}
            for d in (_S["used"], _S["old"]):  # this build's blocks, then the last ones' while there is room
                for k, v in d.items():
                    if k not in D and n < 4e8:
                        D[k] = v
                        n += v.nbytes + 60
            memo.put(P_, pickle.dumps(D, protocol=5))

        atexit.register(save)

    def g(P):
        P = np.atleast_2d(np.asarray(P, float))
        if len(P) < 400 or not memo.ON:
            return _run(P)
        c = np.floor(P / BLOCK).astype(np.int64)
        q = (c[:, 0] + 100000) * 1000000 + c[:, 1] + 100000
        o = np.argsort(q, kind="stable")
        cut = np.flatnonzero(np.diff(q[o])) + 1
        first = np.r_[0, cut]
        G = np.split(o, cut)
        if len(G) * 40 > len(P):
            return _run(P)  # points strewn thinly: quicker to work out
        B = c[o[first]]
        _signs(B)
        Q = P[o]
        out = np.empty(len(P))
        todo = []
        for b, a, i in zip(map(tuple, B.tolist()), first, G):
            k = hashlib.blake2b(Q[a : a + len(i)].tobytes() + _S["sign"][b], digest_size=16).digest()
            v = _S["used"].get(k)
            if v is None:
                v = _S["old"].get(k)
            if v is None:
                todo.append((k, i))
            else:
                _S["used"][k] = v
                out[i] = v
        if todo:
            H = _run(P[np.concatenate([i for _, i in todo])])
            n = 0
            for k, i in todo:
                v = H[n : n + len(i)].copy()
                n += len(i)
                _S["used"][k] = v
                out[i] = v
        return out

    return g
