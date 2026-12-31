"""What build3d.py worked out last time, kept with a fingerprint of everything it was made from: a part whose fingerprint is unchanged is
taken from here, any other is worked out again. V2_MEMO=0 switches it off (everything from scratch). The files may be deleted at any time."""

import atexit
import hashlib
import os
import pickle
import threading
import time
from pathlib import Path

import numpy as np

V2 = Path(__file__).resolve().parent
ON = os.environ.get("V2_MEMO", "1") != "0"
DIR = Path(os.environ.get("V2_MEMO_DIR", Path.home() / ".cache/librecorsa-shanghai"))
KEEP_DAYS = 3
CAP = 1.5e9  # bytes in all, the longest unused go first
_PID = os.getpid()


def _feed(h, x):
    if isinstance(x, np.ndarray) and x.dtype != object:
        h.update(f"{x.dtype}{x.shape}".encode())
        h.update(np.ascontiguousarray(x).tobytes())
    elif hasattr(x, "geom_type"):
        h.update(x.wkb)
    elif isinstance(x, (bytes, bytearray)):
        h.update(b"b")
        h.update(x)
    elif isinstance(x, Path):
        h.update(str(x.name).encode())
        h.update(x.read_bytes() if x.exists() else b"-")
    elif isinstance(x, (list, tuple)):
        h.update(f"[{len(x)}".encode())
        [_feed(h, y) for y in x]
    elif isinstance(x, dict):
        h.update(f"{{{len(x)}".encode())
        [(_feed(h, k), _feed(h, v)) for k, v in x.items()]
    elif x is None or isinstance(x, (str, int, float, bool, np.generic)):
        h.update(repr(x).encode())
    else:
        raise TypeError(f"no fingerprint for {type(x)}")
    h.update(b";")


def key(*parts):
    h = hashlib.blake2b(digest_size=16)
    _feed(h, parts)
    return h.hexdigest()


def src(*names):
    """these source files, as part of a fingerprint"""
    return [V2 / n for n in names]


def memo(tag, parts, f):
    if not ON:
        return f()
    p = DIR / f"{tag}-{key(*parts)}.pkl"
    try:
        r = pickle.loads(p.read_bytes())
        os.utime(p)
        return r
    except (OSError, EOFError, pickle.UnpicklingError):
        pass
    r = f()
    put(p, pickle.dumps(r, protocol=5))
    return r


def put(p, data):
    DIR.mkdir(parents=True, exist_ok=True)
    q = p.with_suffix(f".{os.getpid()}-{threading.get_ident()}.tmp")
    q.write_bytes(data)
    os.replace(q, p)


@atexit.register
def _tidy():
    if os.getpid() != _PID or not DIR.exists():
        return
    F = sorted(((p.stat().st_mtime, p.stat().st_size, p) for p in DIR.glob("*.pkl")), reverse=True)
    n = 0
    for t, s, p in F:
        n += s
        if n > CAP or time.time() - t > KEEP_DAYS * 86400:
            p.unlink(missing_ok=True)
