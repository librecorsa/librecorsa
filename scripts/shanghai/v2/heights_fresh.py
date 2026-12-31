"""exit 0: the ground's heights (heights.py) are still those of these roads, walls and banks, nothing to do; 1: work them out"""

import re
import sys
from pathlib import Path

import numpy as np

V2 = Path(__file__).resolve().parent
S = re.search(r"^[^#\n]*\bSMOOTH(?:, *\w+)* *= *[^\n]*?V2 / \"([^\"]+)\"", (V2 / "heights.py").read_text(), re.M)
try:
    A, B = V2 / "out/road_heights.npz", V2 / S[1]
    m = lambda n: (V2 / n).stat().st_mtime
    same = (
        abs(float(np.load(A)["key"]) - m("out/roads2d.json")) < 1e-3
        and abs(float(np.load(B)["key"]) - sum(m(n) % 1e6 for n in ("out/roads2d.json", "barriers.json", "bank.json"))) < 1e-3
    )
    D = V2.parent / "data"
    made = min(A.stat().st_mtime, B.stat().st_mtime)
    newer = [
        p.name
        for p in (V2 / "frame.py", V2 / "heights.py", *(D / n for n in ("scenery.json", "track_fit.json", "elevation_profile.json")))
        if p.stat().st_mtime > made
    ]
except (OSError, KeyError, TypeError) as e:
    print("  heights: to be worked out", type(e).__name__)
    sys.exit(1)
if same and not newer:
    print("  heights: roads, walls and banks unchanged, kept")
    sys.exit(0)
print("  heights: to be worked out", newer)
sys.exit(1)
