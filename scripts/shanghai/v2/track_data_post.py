"""After upstream's builder (scripts/tracks/build_blender_track.py) has written public/tracks/<id>/track_data.json, set
what the builder cannot know from the model, from the FIA documents and the imagery (numbers only):
  - turns: the 16 official corners (data/corners.json, MultiViewer / F1 corner markers) instead of the builder's
    curvature-detected ones (it finds 11-12), with the builder's own field formulas; samples' `turn` follows;
  - sectors: the FIA lengths 1,430 / 1,569 / 2,452 m (Competition Notes, circuit map), scaled to the built lap, from
    the control line (our s 0: the FIA map's control line at marshal post 20, under the bridge); samples' `sec` follows;
  - spawnGrid: the painted grid boxes, measured on satellite close-ups of the pit straight (the pole box's front line
    ~183 m past the control line; the grid runs back over it), pole first, 20 slots (upstream's MAX_SLOTS);
  - pitLane (upstream's v2, src/lib/sim/pit/pit-lane.ts): the full-resolution lane (150 m of lap before the entry,
    the PIT road's centre, 150 m of lap after the exit), leaveM / rejoinM where it is more than 2 m past the road edge,
    the speed-limit zone and limit from the FIA pit lane drawing (Competition Notes, page 3: entry line just before the
    garages, exit line just after them; 80 km/h), and one box per numbered garage (1-33, from the entry end; the FIA's
    A-C and the gaps between the garage blocks as drawn), in front of its garage on the working lane.
   python3 v2/track_data_post.py <track id>"""

import json, math, sys
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
SH = V2.parent
DATA = SH / "data"
ROOT = SH.parents[1]
sys.path.insert(0, str(V2))
sys.path.insert(0, str(ROOT / "scripts/tracks"))
import frame as FR
from scipy.ndimage import gaussian_filter1d

tid = sys.argv[1] if len(sys.argv) > 1 else "shanghai"
TD = ROOT / "public/tracks" / tid / "track_data.json"
D = json.loads(TD.read_text())
off = np.array(D["metadata"]["modelOffset"], float)
L = float(D["metadata"]["lengthMeters"])
SM = D["samples"]
n = len(SM)
P = np.array([q["p"] for q in SM], float)
S = np.array([q["s"] for q in SM], float)
Tt = np.array([q["t"] for q in SM], float)
Wd = np.array([q["w"] for q in SM], float)
Bk = np.array([q.get("b", 0.0) for q in SM], float)
t2 = Tt[:, [0, 2]] / np.linalg.norm(Tt[:, [0, 2]], axis=1, keepdims=True)
RG = np.stack([-t2[:, 1], t2[:, 0]], 1)
ds = L / n
N2D = json.loads((V2 / "out/roads2d.json").read_text())
import os  # LAYOUT=<key>: an alternate layout (v2/layout.py)

LAYOUT = os.environ.get("LAYOUT") or None
if LAYOUT:
    import layout as _LYM

    LY = _LYM.load(LAYOUT, N2D)
else:
    LY = None


def world(Pw):
    """working frame (n, 2) -> track-data world (n, 3) on the height field"""
    M = FR.to_m(Pw)
    return np.c_[M[:, 0], FR.height(M), -M[:, 1]] + off


def at_s(s):
    i = int(np.searchsorted(S, s % L, side="right") - 1) % n
    return i


log = []

# ---- 1. turns --------------------------------------------------------------------------------------------------------
CO = json.loads((DATA / "corners.json").read_text())
hd = np.unwrap(np.arctan2(t2[:, 0], t2[:, 1]))  # heading, x east / z south
k = np.gradient(np.r_[hd, hd[:3] + (hd[-1] - hd[0] + (hd[1] - hd[0]))][:n]) / ds
k = gaussian_filter1d(k, 1.5, mode="wrap")
turns = []
turn_of = np.zeros(n, int)
_rows = (
    [(num, s_fia * L / CO["lap_m"]) for num, s_fia in CO["rows"]] if LY is None else [(num, sl * L / LY.L) for num, sl in LY.turn_rows()[0]]
)
for num, sa in _rows:
    i0 = at_s(sa)
    win = [(i0 + j) % n for j in range(-int(40 / ds), int(40 / ds) + 1)]
    ap = max(win, key=lambda j: abs(k[j]))
    sg = np.sign(k[ap])
    idx = [ap]
    for step in (-1, 1):  # the corner: same sign, tighter than R 500 m
        j = ap
        while True:
            j2 = (j + step) % n
            if np.sign(k[j2]) != sg or abs(k[j2]) < 1 / 500 or abs(j2 - ap) % n > int(150 / ds):
                break
            idx.append(j2)
            j = j2
    idx = sorted(idx, key=lambda j: (j - ap + n // 2) % n)
    ang = abs(float(np.sum(k[idx]) * ds))
    r = 1.0 / max(1e-4, abs(k[ap]))
    v = min(330.0, math.sqrt(3.2 * 9.81 * r) * 3.6)
    gear = int(np.clip(round(1 + v / 42), 2, 8))
    d = "right" if sg > 0 else "left"
    for q in idx:
        turn_of[q] = num
    turns.append(
        {
            "number": num,
            "name": f"Turn {num}",
            "complexName": f"Turn {num}",
            "sector": 0,
            "elevationM": round(float(P[ap, 1]), 1),
            "bankingDeg": round(math.degrees(float(Bk[ap])), 1),
            "apexSpeedKmh": int(round(v)),
            "gear": gear,
            "direction": d,
            "radiusM": int(round(r)),
            "angleDeg": int(round(math.degrees(ang))),
            "description": f"{'Right' if d == 'right' else 'Left'}-hander, {math.degrees(ang):.0f}° at R≈{r:.0f} m.",
            "sApprox": int(round(S[ap])),
        }
    )
# the sign convention: the builder's own turn nearest an official one tells which sign is 'right'
old = D.get("turns", [])
if old:
    agree = sum(1 for t in turns for o in old if abs(o["sApprox"] - t["sApprox"]) < 40 and o["direction"] == t["direction"])
    clash = sum(1 for t in turns for o in old if abs(o["sApprox"] - t["sApprox"]) < 40 and o["direction"] != t["direction"])
    if clash > agree:
        for t in turns:
            t["direction"] = "left" if t["direction"] == "right" else "right"
            t["description"] = ("Right" if t["direction"] == "right" else "Left") + t["description"][
                4 if t["description"].startswith("Left") else 5 :
            ]
    log.append(
        f"turns: {len(turns)} {'official' if LY is None else '(the GP corners on the lap, then its own)'} (directions checked against the builder's: {max(agree, clash)} agree)"
    )

# ---- 2. sectors ------------------------------------------------------------------------------------------------------
F26 = json.loads((DATA / "fia_2026.json").read_text())
sl = np.array(F26["sectors_m"], float)
b = np.r_[0, np.cumsum(sl)] * L / F26["lap_m"]
b[-1] = L
if LY is not None:
    b = np.array(LY.sector_bounds()) * L / LY.L
    b[-1] = L  # no published sectors: S1 as the GP's, S2 to its own road


def gate(i):
    hw = Wd[i] / 2
    lp = P[i] + np.array([-RG[i, 0] * hw, math.sin(Bk[i]) * hw, -RG[i, 1] * hw])
    rp = P[i] + np.array([RG[i, 0] * hw, -math.sin(Bk[i]) * hw, RG[i, 1] * hw])
    return {
        "s": round(float(S[i]), 2),
        "left": [round(float(v), 3) for v in lp],
        "right": [round(float(v), 3) for v in rp],
        "normal": [round(float(v), 5) for v in Tt[i]],
    }


D["sectors"] = [
    {"id": q + 1, "startS": round(float(b[q]), 2), "endS": round(float(b[q + 1]), 2), "gate": gate(at_s(b[q]))} for q in range(3)
]
for t in turns:
    t["sector"] = int(np.searchsorted(b, t["sApprox"], side="right"))
for i, q in enumerate(SM):
    q["sec"] = int(np.searchsorted(b, S[i], side="right"))
    q["turn"] = int(turn_of[i])
D["turns"] = turns
log.append(f"sectors: {', '.join(f'{x:.0f}' for x in b[1:])} m")

# ---- 3. grid ---------------------------------------------------------------------------------------------------------
GRID = LY is None or LY.on_control_line  # the painted boxes: only for laps over them (East: the builder's grid)
if GRID:
    GC2 = np.array(N2D["roads"]["GP"]["centre"])
    GS2 = __import__("glab").arc(GC2)
    L2 = GS2[-1]
    dd = np.arange(-260.0, 200.0, 0.1)  # around the control line, working-frame s
    Pg = np.c_[np.interp(dd % L2, GS2, GC2[:, 0]), np.interp(dd % L2, GS2, GC2[:, 1])]
    Tg = np.gradient(Pg, axis=0)
    Tg /= np.linalg.norm(Tg, axis=1, keepdims=True)
    NLg = np.stack([-Tg[:, 1], Tg[:, 0]], 1)
    import markings as MKG  # the same read paints the boxes (build3d.py)

    grid = [(g[0], g[1], g[2]) for g in MKG.grid_read(N2D)[0]]
    grid = grid[:28]
    log.append(
        f"grid: {len(grid)} painted boxes, pole front line at working s {grid[0][0]:.1f} m ({grid[0][2]}), spacing {np.median(-np.diff([g[0] for g in grid])):.2f} m"
    )
    # map working s / lateral (+ left) to the built samples: the box's front point in the world, projected on the samples
    spawn = []
    for slot, (sf, lat_w, side) in enumerate(grid[:20], 1):
        pw = np.interp(sf - 2.0, dd, Pg[:, 0]), np.interp(sf - 2.0, dd, Pg[:, 1])
        nl = np.array([np.interp(sf - 2.0, dd, NLg[:, 0]), np.interp(sf - 2.0, dd, NLg[:, 1])])
        q = world(np.array([pw]) + nl * lat_w)[0]
        i = int(np.argmin(np.linalg.norm(P[:, [0, 2]] - q[[0, 2]], axis=1)))
        lat = float((q[[0, 2]] - P[i, [0, 2]]) @ RG[i])
        along = float((q[[0, 2]] - P[i, [0, 2]]) @ t2[i])
        ss = (S[i] + along) % L
        fw = Tt[i] / np.linalg.norm(Tt[i])
        pos = (
            P[i]
            + np.array([t2[i, 0] * along, 0, t2[i, 1] * along])
            + np.array([RG[i, 0] * lat, -math.sin(Bk[i]) * lat + 0.11, RG[i, 1] * lat])
        )
        spawn.append(
            {
                "slot": slot,
                "s": round(float(ss), 2),
                "lateral": round(lat, 2),
                "position": [round(float(v), 3) for v in pos],
                "yawRad": round(math.atan2(fw[0], fw[2]), 4),
                "forward": [round(float(v), 5) for v in fw],
            }
        )
    D["spawnGrid"] = spawn


# ---- 4. pit lane (v2) ------------------------------------------------------------------------------------------------
def wide_bend(E, out=3.0, reach=14.0):
    """the lane line on the outer half of the road through the entry road's tight bend, where cars really run: a car a little wide of the middle
    there was taken for one that had left the pit lane (driven with the game's own judge)"""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(E, axis=0), axis=1))]
    q = np.arange(0, s[-1], 1.0)
    P = np.c_[np.interp(q, s, E[:, 0]), np.interp(q, s, E[:, 1])]
    t = np.gradient(P, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    h = np.convolve(np.gradient(np.unwrap(np.arctan2(t[:, 1], t[:, 0]))), np.ones(9) / 9, "same")
    m = q < 200
    k = int(np.argmax(np.abs(h) * m))
    w = np.exp(-(((s - q[k]) / reach) ** 2))
    n = np.gradient(E, axis=0)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    print(f"  pit entry bend at {q[k]:.0f} m of the entry road, radius {1 / abs(h[k]):.0f} m: lane line {out} m further out")
    return E + np.c_[n[:, 1], -n[:, 0]] * (np.sign(h[k]) * out * w)[:, None]


def entry_corner(E, at, R=14.4, out=(3.45, 0.65)):
    """the lane line round the corner where the link road meets the pit road (at): straight in, one arc of R metres, straight out, `out` metres wide of
    the roads' middles before and after it (the two middles don't meet)"""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(E, axis=0), axis=1))]
    f = lambda u: np.c_[np.interp(u, s, E[:, 0]), np.interp(u, s, E[:, 1])]
    k = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
    sc = s[int(np.argmin(np.linalg.norm(E - at, axis=1)))]
    p1, q1, p2, q2 = f(np.array([sc - 50.0, sc - 28.0, sc + 28.0, sc + 50.0]))
    d1, d2 = (q1 - p1) / np.linalg.norm(q1 - p1), (q2 - p2) / np.linalg.norm(q2 - p2)
    a, b = np.linalg.solve(np.c_[d1, -d2], p2 - p1)
    X = p1 + d1 * a
    turn = np.sign(d1[0] * d2[1] - d1[1] * d2[0])
    n1, n2 = (np.array([d[1], -d[0]]) * turn for d in (d1, d2))
    al = np.arccos(np.clip(d1 @ d2, -1, 1))
    T = R * np.tan(al / 2)
    Y = np.linalg.solve(np.array([n1, n2]), np.array([n1 @ X + out[0], n2 @ X + out[1]]))
    u = np.arange(60.0, T, -1.0)
    s1, s2 = s[int(np.argmin(np.linalg.norm(E - (X - d1 * 60), axis=1)))], s[int(np.argmin(np.linalg.norm(E - (X + d2 * 60), axis=1)))]

    def leg(d, n, sg, o):
        L = X - sg * d * u[:, None]
        t_ = cKDTree(f(np.arange(0, s[-1], 0.25)))
        M = t_.data[t_.query(L)[1]]
        w = k((60 - u) / 25)[:, None]
        return M * (1 - w) + L * w + n * (o * k((60 - u) / 35))[:, None]

    A, B = leg(d1, n1, 1, out[0]), leg(d2, n2, -1, out[1])[::-1]
    t1 = Y - d1 * T
    c = t1 - n1 * R
    g = np.linspace(0, al, 14)
    arc = c + R * (np.cos(g)[:, None] * n1 + np.sin(g)[:, None] * d1)
    A = A[(A - t1) @ d1 < -0.5]
    B = B[(B - (Y + d2 * T)) @ d2 > 0.5]
    print(f"  pit entry corner: {np.degrees(al):.0f} degrees, radius {R:.0f} m, {np.linalg.norm(X - at):.1f} m from the roads' joint")
    return np.r_[E[s < s1 - 0.5], A, arc, B, E[s > s2 + 0.5]]


from scipy.spatial import cKDTree
from scipy.spatial import cKDTree as cKDTree_

PITLANE = LY is None or LY.pit_entry is not None  # East layouts: no pit lane on the lap (the builder's empty one stays)
if PITLANE:
    PIT = np.array(N2D["roads"]["PIT"]["centre"])
    PS = np.r_[0, np.cumsum(np.linalg.norm(np.diff(PIT, axis=0), axis=1))]
    GCw = world(GC2)
    gt_ = np.gradient(GC2, axis=0)
    gt_ /= np.linalg.norm(gt_, axis=1, keepdims=True)

    def join(q, d):
        ok = (gt_ @ (d / np.linalg.norm(d))) > np.cos(np.radians(35))
        dist = np.linalg.norm(GC2 - q, axis=1)
        dist[~ok] = np.inf
        return int(np.argmin(dist))

    # the pit entry is the link road that leaves the lap before T16 (C_PITENTRY_LINK) and runs into the PIT road (whose
    # own first point is the junction with the inner-circuit link by T10)
    LK = np.array(N2D["roads"]["C_PITENTRY_LINK"]["centre"])
    kp = int(np.argmin(np.linalg.norm(PIT - LK[-1], axis=1)))
    ENTRY = np.r_[LK, PIT[kp + 1 :]]
    if LY is not None:  # a layout: its own pit route, on its own lap
        ENTRY = LY.pit_entry
        GC2 = LY.C
        gt_ = np.gradient(GC2, axis=0)
        gt_ /= np.linalg.norm(gt_, axis=1, keepdims=True)
    ENTRY = entry_corner(ENTRY, LK[-1]) if np.linalg.norm(ENTRY - LK[-1], axis=1).min() < 4.0 else wide_bend(ENTRY)
    # along the garages the cars run on the dark lane, left of the painted strip: its middle, not the whole width's
    import markings as _MK

    _k = lambda u: np.clip(u, 0, 1) ** 2 * (3 - 2 * np.clip(u, 0, 1))
    _pt = cKDTree_(PIT)
    _sp = PS[_pt.query(ENTRY)[1]]
    _n = np.gradient(ENTRY, axis=0)
    _n /= np.linalg.norm(_n, axis=1, keepdims=True)
    ENTRY = (
        ENTRY
        + np.c_[-_n[:, 1], _n[:, 0]]
        * (_MK.STRIP_W / 2 * _k((_sp - _MK.STRIP_RUN[0]) / (_MK.STRIP_RUN[1] - _MK.STRIP_RUN[0])) * _k((_MK.STRIP_S[1] + 30 - _sp) / 30))[
            :, None
        ]
    )
    i0 = join(ENTRY[0], ENTRY[5] - ENTRY[0])
    i1 = join(PIT[-1], PIT[-1] - PIT[-6])
    m2 = len(GC2)
    pre = GC2[[(i0 - j) % m2 for j in range(150, 0, -1)]]
    post = GC2[[(i1 + j) % m2 for j in range(1, 151)]]
    lane = np.r_[pre, ENTRY, post]
    PIT_full, PS_full = PIT, PS
    PIT = ENTRY
    PS = np.r_[0, np.cumsum(np.linalg.norm(np.diff(PIT, axis=0), axis=1))]
    LW = world(lane)
    cum = np.r_[0, np.cumsum(np.linalg.norm(np.diff(LW[:, [0, 2]], axis=0), axis=1))]
    pit_off = len(pre)
    pit_cum0 = cum[pit_off]  # lane metres where the PIT road starts

    def pit_s_to_lane(s_pit):
        return float(pit_cum0 + np.interp(s_pit, PS, cum[pit_off : pit_off + len(PIT)] - pit_cum0))

    # off-road: more than 2 m past the road edge (pit-lane.ts / export_pit_lanes.py)
    from scipy.spatial import cKDTree

    # projected as the game does: each point near the previous one's lap position (the T15-T16 leg runs beside the
    # back straight, where a nearest-point projection jumps), the first from anywhere
    tr = cKDTree(P[:, [0, 2]])
    _, i_ = tr.query(LW[0, [0, 2]])
    ii = np.zeros(len(LW), int)
    win = int(60 / ds)
    for j in range(len(LW)):
        cand = np.array([(i_ + c) % n for c in range(-win, win + 1)])
        i_ = int(cand[np.argmin(np.linalg.norm(P[cand][:, [0, 2]] - LW[j, [0, 2]], axis=1))])
        ii[j] = i_
    latl = np.abs(np.einsum("ij,ij->i", LW[:, [0, 2]] - P[ii][:, [0, 2]], RG[ii])) - Wd[ii] / 2
    offr = latl > 2.0
    best = (0, 0)
    j = 0
    while j < len(offr):
        if not offr[j]:
            j += 1
            continue
        k2 = j
        while k2 + 1 < len(offr) and offr[k2 + 1]:
            k2 += 1
        if k2 - j > best[1] - best[0]:
            best = (j, k2)
        j = k2 + 1
    leaveM, rejoinM = float(cum[best[0]]), float(cum[best[1]])
    # one box per team (11 x 3 garages), in front of its middle garage: the same spots markings.py paints
    import markings as MKG

    boxes = []
    for _k, _c, _d, _g in MKG.pit_boxes(N2D):
        w0, w1 = world(_c[None])[0], world((_c + _d)[None])[0]
        yaw = math.atan2(w1[0] - w0[0], w1[2] - w0[2])
        boxes.append([round(float(w0[0]), 2), round(float(w0[1]), 2), round(float(w0[2]), 2), round(yaw, 4)])
    # speed-limit lines: the same two spots markings.py paints
    onlane = lambda s: float(
        cum[pit_off + int(np.argmin(np.linalg.norm(PIT - [np.interp(s, PS_full, PIT_full[:, j]) for j in (0, 1)], axis=1)))]
    )
    limitStartM, limitEndM = (onlane(s) for s in MKG.limit_s(N2D))
    step = np.r_[True, np.linalg.norm(np.diff(LW[:, [0, 2]], axis=0), axis=1).cumsum() > 0]  # thin to <= 3 m apart (straight runs)
    keep = [0]
    for j in range(1, len(LW)):
        if cum[j] - cum[keep[-1]] >= 3.0 or j == len(LW) - 1:
            keep.append(j)
    pl = D.get("pitLane", {})
    D["pitLane"] = {
        "entryS": pl.get("entryS"),
        "exitS": pl.get("exitS"),
        "widthM": pl.get("widthM", 10),
        "centerline": [[round(float(v), 2) for v in LW[j]] for j in keep],
        "v": 2,
        "leaveM": round(leaveM, 2),
        "rejoinM": round(rejoinM, 2),
        "limitStartM": round(max(leaveM, limitStartM), 2),
        "limitEndM": round(min(rejoinM, limitEndM), 2),
        "boxes": boxes,
        "limitKmh": int(F26["pit_lane"]["speed_limit_kmh"]),
    }
    # the lane ends at the painted
    # exit line across it, where the speed limit ends, not where it merges into the lap ~70 m on
    D["pitLane"]["rejoinM"] = D["pitLane"]["limitEndM"]
    # the centreline was thinned: leave / rejoin / limits are on the full-resolution cum; re-measure on the thinned line
    cl = np.array(D["pitLane"]["centerline"])
    cc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(cl[:, [0, 2]], axis=0), axis=1))]
    for key in ("leaveM", "rejoinM", "limitStartM", "limitEndM"):
        x = D["pitLane"][key]
        D["pitLane"][key] = round(float(np.interp(x, cum[keep], cc)), 2)
    D["metadata"]["pitboxes"] = len(boxes)
# our surfaces are drawn as built (folds along the road edges at the same places every build): upstream's
# builder marks a model built from surfaces `conformSurfaces`, and the game then re-lays the visual road onto the
# builder's collision ribbon (sampled every 5 m, its own width): where the ribbon and our road differ by cm, the road
# folds along the ribbon's edge while the grass beside it stays. Our surfaces are one watertight height function
# (v2/heights.py), so they are drawn as modelled; physics keeps the builder's colliders (sampled from the same road).
D["metadata"].setdefault("mesh", {})["conformSurfaces"] = False
# the drawn asphalt and paint get the game's road shader (the builder lists the materials of its Road* input, now only the
# hidden lap road, which has none)
D["metadata"]["mesh"][
    "roadMaterials"
] = []  # (seen in the real game) the road keeps its own grain and rubbered line: the shared asphalt effect tilts 2.5 m cells of it, which read as cobbles in a low sun. The wet look comes by name ("Road")
# instanced scenery files drawn with the circuit (scenery-instances.ts): the 3D grass tufts
# and the buildings (v2/buildings.py)
_sc = [
    f"/tracks/{tid}/scenery/{n}.glb"
    for n in ("buildings", "backdrop", "trees", "props")
    if (ROOT / "public/tracks" / tid / f"scenery/{n}.glb").exists()
]
if _sc:
    D["metadata"]["mesh"]["scenery"] = _sc
# ... and they cast no shadow (jagged teeth and brown wedges along every edge): the game lets a
# mesh cast when its box is over 1.2 m tall, and each of our flat layers spans the site's 7 m of climb, so they shaded
# each other in shadow-map teeth at a low sun (scene-builder.ts says as much; the road fit used to tag them 'onGround')
_PC = (
    "Yellow",
    "Green",
    "Black",
    "White",
    "Blue",
    "Royal",
    "Red",
    "Orange",
    "Purple",
    "Cyan",
    "Amber",
    "Crimson",
    "Magenta",
)  # brand_kit.PAINT
D["metadata"]["mesh"]["noShadowMeshes"] = [
    "Asphalt_GP",
    "PitLane",
    "PitLane_Concrete",
    "PitLane_Paint_Green",
    "PitLane_Paint_Blue",
    "Asphalt_Layouts",
    "Asphalt_Verge",
    "Runoff_Side_Concrete",
    "Runoff_Side_Asphalt",
    "Paint_Lines",
    "Paint_Lines_Yellow",
    "Grass_Placeholder",
    "Kerb",
    "Kerb_Apex",
    "Deco_Kerb",
    "Deco_Kerb_Hump",
    "Deco_Kerb_Blue",
    "Deco_Kerb_White",
    "Deco_Kerb_Gap",
    "Asphalt_Outfield_Dark",
    "Asphalt_Outfield_Worn",
    "Concrete_Grid",
    "Concrete_Grid_Blue",
    "Asphalt_Outfield_Blue",
    "Deco_Kerb_Pale",
    "Deco_Kerb_Apex",
    "Worn_Gutter",
    "Ground_Earth",
    "Gravel_Trap",
    "Gravel_Track",
    "Gravel_Worn",
    "Grass_Edge",
    "Grass_Edge_Path",
    "Gravel_Edge",
    "Gravel_Edge_Path",
    "Ground_Marks",
    "Ground_Marks_Grass",
    "Asphalt_Outfield",
    "Concrete_Outfield",
    "Concrete_Lip",
    "Concrete_Lip_Pale",
    "Asphalt_Outfield_New",
    "Asphalt_Outfield_Warm",
    "Asphalt_Outfield_Fresh",
    "Concrete_Yard",
    "Concrete_Runway",
    "Stone_Plaza",
    "Stone_Plaza_Dark",
    "Concrete_Grid_Green",
    "Rail_Ballast",
    "Turf_Carpet",
    "Slot_Drain",
    "Slot_Drain_Old",
    "Concrete_Lip_Old",
    "Asphalt_Outfield_Dusty",
    "Asphalt_Outfield_Ash",
    "Asphalt_Ring_Road",
    "Bank_Netting",
    "Asphalt_Outfield_Grey",
    "Concrete_Border_Olive",
    "Concrete_Border_White",
    "Concrete_Border_Grid",
    "Concrete_Runway_Wet",
    "Concrete_Straight_Grey",
    "Turf_Cloth_Dark",
    "Turf_Mat",
    "Turf_Mat_Pale",
    "Ground_Soil",
    "Tyrewall_Base",
    *[f"Paint_Runoff_{c}" for c in _PC],
    *[f"Paint_Runoff_Art_{c}_{a}" for c in _PC for a in ("Wordmark", "Wordtall", "Mark")],
    "Paint_Lawn_White",
    "Grass_Lawn",
    "Lake_Water",
    "Barrier_mesh",
    *[f"Grass_Bank_{k}" for k in ("T13", "T14", "T14S", "T3T5", "T6", "T6T8", "backR")],
]  # flat ground (run-off graphics named by colour, graphic, section length); the fence mesh is alpha-blended: its shadow would be a solid band
# each layout's own pieces of the ground and kerbs (build3d: layout_local regions) cast no shadow either
_ns = D["metadata"]["mesh"]["noShadowMeshes"]
_ns += [n + "_L" for n in _ns if n != "Barrier_mesh"] + ["Gravel_Thin_L"]
_ns += [n + "_T3" for n in _ns if n != "Barrier_mesh"]
if not PITLANE:  # East layouts: no pit lane on the lap
    D["pitLane"] = {"none": True}
    D["metadata"]["pitboxes"] = 0
    log.append("pit lane: none on this lap")
if PITLANE:
    log.append(
        f"pit lane: {cc[-1]:.0f} m, leaves {D['pitLane']['leaveM']:.0f} m / rejoins {D['pitLane']['rejoinM']:.0f} m, limit {D['pitLane']['limitKmh']} km/h "
        f"{D['pitLane']['limitStartM']:.0f}-{D['pitLane']['limitEndM']:.0f} m, {len(boxes)} boxes "
    )
TD.write_text(json.dumps(D, separators=(",", ":"), ensure_ascii=False))
# the circuit list (upstream's builder registers the track with its own turn count and the 'sim' grade): our counts,
# and 'original' (built for LibreCorsa: its own surfaces, kerbs, elevation, scenery), as the v1 entry
IX = ROOT / "public/tracks/index.json"
raw = IX.read_text()
I = json.loads(raw)
for e in I:
    if e["id"] == tid:
        e.update(turns=len(turns), lengthM=round(L, 2), quality="original")
        if tid == "shanghai":
            e["layout"] = "Grand Prix layout"
        if LY is not None:
            e["layout"] = LY.spec["layout"]
IX.write_text(json.dumps(I, indent=2, ensure_ascii=False) + ("\n" if raw.endswith("\n") else ""))
log.append(f"index.json: {tid} {len(turns)} turns, {L:.0f} m, original")
print("\n".join(log))
print("wrote", TD)
