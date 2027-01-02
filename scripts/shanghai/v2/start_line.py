"""The racing line a layout starts from when it is built for the first time (start_lines.json): the builder keeps the lines of the
track_data.json it finds, and its own first guess is too rough for some layouts.   python3 v2/start_line.py ID"""

import json
import sys
from pathlib import Path

V2 = Path(__file__).resolve().parent
ID = sys.argv[1]
TD = V2.parents[2] / f"public/tracks/{ID}/track_data.json"
D = json.loads((V2 / "start_lines.json").read_text()).get(ID)
if D and not TD.exists():
    TD.parent.mkdir(parents=True, exist_ok=True)
    TD.write_text(json.dumps(D))
    print(f"racing lines: {ID} starts from start_lines.json")
