"""Held passes split clean / other (orchestrator's rule, 18 Dec), from a diag probe dump (<stem>-diag.json).

A pass: two AI cars swap order (D.order, 0.5 s snapshots, retired cars already left out, so a place gained by a
retirement is no swap) and the new order holds >= 10 s (the next swap of the pair >= 10 s later, or none and the race
runs on >= 10 s). Clean when also: no contact between the two in the 2 s before the swap (D.episodes / D.impacts), neither
car in the pit lane at the swap (D.order[i][2], where recorded), neither car > 1 m off the road at the swap (D.offs
intervals, kerb-inclusive). Other: every held pass that isn't clean, by first reason.
Launch: a swap in the first LAUNCH_S after lights out (the race clock, D.order's t, starts there) is a launch pass,
reported apart (held or not) and not counted toward the bar; racecraft passes are the held ones after it.
Usage: python3 cleanpass.py <stem> ...
"""
import itertools, json, os, sys

LAUNCH_S = 20.0


def analyse(diag):
    d = json.load(open(diag))
    O = d.get("order") or []
    if not O:
        return None
    pit_known = any(len(r) > 2 for r in O)
    contacts = [(e["t"], {e["a"], e["b"]}) for e in d.get("episodes", []) if e.get("t") is not None]
    contacts += [(i[0], {i[1], i[2]}) for i in d.get("impacts", []) if i and i[0] is not None]
    end_t = O[-1][0]
    offs = [(o["code"], o["t"], o.get("endT", end_t)) for o in d.get("offs", [])]
    cars = sorted({c for r in O for c in r[1]})
    out = {"held": 0, "clean": 0, "contact": 0, "pit": 0, "off": 0, "flips": 0, "launch": 0, "launchHeld": 0, "pitKnown": pit_known, "list": []}
    for x, y in itertools.combinations(cars, 2):
        prev = None
        changes = []
        for r in O:
            t, o = r[0], r[1]
            if x not in o or y not in o:
                continue
            s = 1 if o.index(x) < o.index(y) else -1
            if prev is not None and s != prev:
                changes.append((t, r[2] if len(r) > 2 else [], o[0 if s == 1 else 0]))
            prev = s
        for i, (t, pits, _) in enumerate(changes):
            out["flips"] += 1
            nxt = changes[i + 1][0] if i + 1 < len(changes) else end_t
            if t < LAUNCH_S:
                out["launch"] += 1
                out["launchHeld"] += nxt - t >= 10
                continue
            if nxt - t < 10:
                continue
            out["held"] += 1
            why = None
            if any(t - 2 <= ct <= t + 0.5 and pair == {x, y} for ct, pair in contacts):
                why = "contact"
            elif x in pits or y in pits:
                why = "pit"
            elif any(c in (x, y) and a <= t <= b for c, a, b in offs):
                why = "off"
            out[why or "clean"] += 1
            out["list"].append((t, x, y, why or "clean"))
    return out


for stem in sys.argv[1:]:
    p = stem + "-diag.json" if not stem.endswith(".json") else stem
    if not os.path.exists(p):
        print(f"{stem}: no diag")
        continue
    r = analyse(p)
    if r is None:
        print(f"{stem}: no order")
        continue
    print(
        f"{os.path.basename(stem)}: launch {r['launch']} (held {r['launchHeld']}); racecraft held {r['held']} = clean {r['clean']} + other {r['held'] - r['clean']} "
        f"(contact {r['contact']}, pit {r['pit']}{'' if r['pitKnown'] else ' [pit not recorded]'}, off {r['off']}); flips {r['flips']}"
    )
