"""Fixed lap labels: the "s" every run, kerb, board and gantry of this folder is placed by. They are the arc length of the
GP centre as it was (data/gp_s.json, one label per station of data/track_fit.json); a later correction of
the road's shape (T3 inside, T6 tip) changes the true lap length by a few metres but not one label, so nothing further
round the lap moves. arc(C): the labels when C is the GP centre, the plain arc length of any other line."""

import json
from pathlib import Path
import numpy as np

_F = Path(__file__).resolve().parent.parent / "data/gp_s.json"
_S = np.array(json.loads(_F.read_text())["s"], float)
_XY = np.array(json.loads(_F.read_text())["xy100"], float)


def is_gp(C):
    return len(C) == len(_S) and float(np.linalg.norm(np.asarray(C, float)[::100] - _XY, axis=1).max()) < 5.0


def arc(C):
    C = np.asarray(C, float)
    return _S.copy() if is_gp(C) else np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
