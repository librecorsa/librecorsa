"""Barrier lines v2/barriers.json runs -> polylines in metres (glTF axes, on the ground), with gates
where a non-race road crosses a run. Used by kit_place.py (the drawn barriers, scenery) and build3d.py (colliders).

    python3 scripts/shanghai/v2/barriers.py        -> v2/out/barrier_lines.json (+ a check of every point vs paving)

A run's polyline is its ROAD FACE (the face the cars meet); the barrier's body extends away from the track.
"""

import json
from pathlib import Path
import numpy as np
from shapely import wkt
from shapely.geometry import LineString, Point
from shapely.ops import unary_union
import ground as GND

V2 = Path(__file__).resolve().parent
STEP = 0.5  # polyline spacing (m)
GATE_W = 5.0  # a gate's clear width (m) where a service road crosses


def _follow(spec, ss, C, S, L, W, sg, service, reach=120.0):
    """d where the wall's road face stands `gap` m in front of the first service road met going out from the GP edge
    (rays along the normal; stations whose ray meets no road take their neighbours' value), smoothed over ~8 m"""
    from scipy.ndimage import gaussian_filter1d, median_filter

    d = np.full(len(ss), np.nan)
    edge = service.boundary
    for k, sv in enumerate(ss):
        i = min(np.searchsorted(S, sv), len(C) - 1)
        e = C[i] + sg * L[i] * W[i] / 2
        hit = LineString([e, e + sg * L[i] * reach]).intersection(service)
        if not hit.is_empty:
            d[k] = Point(e).distance(hit) - spec.get("gap", 0.4)
    ok = ~np.isnan(d)
    if not ok.any():
        raise ValueError("follow_road: no service road beside this run")
    d = np.interp(np.arange(len(d)), np.flatnonzero(ok), d[ok])
    d = median_filter(d, size=15, mode="nearest")
    return gaussian_filter1d(d, 16 / STEP / 4, mode="nearest")


def _road_side_line(N, rid, gap, gp_line):
    """the line `gap` m off road `rid`'s track-side edge: its centre offset by width / 2 + gap towards the GP"""
    r = N["roads"][rid]
    Cc = np.array(r["centre"], float)
    w = np.array(r["width"], float)
    T = np.gradient(Cc, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    Lr = np.c_[-T[:, 1], T[:, 0]]
    best = None
    for sg in (1.0, -1.0):  # the side nearer the GP, judged point by point
        Q = Cc + sg * Lr * (w / 2 + gap)[:, None]
        dist = np.array([gp_line.distance(Point(q)) for q in Q[::8]])
        if best is None or dist.mean() < best[0]:
            best = (dist.mean(), Q)
    return LineString(best[1])


def road_chain(N, spec, s0, s1, side):
    """a wall that follows roads (spec["follow_roads"]): from each road's track-side offset line, the longest stretch
    beside this run (projected between s0 and s1, within 150 m of the GP), ordered along the lap and bridged where
    one road hands over to the next (a corner)"""
    gp = LineString(np.array(N["roads"]["GP"]["centre"], float))
    gap = spec.get("gap", 0.45)
    C = np.array(N["roads"]["GP"]["centre"], float)
    S = __import__("glab").arc(C)
    pieces = []
    for rid in spec["follow_roads"]:
        ln = _road_side_line(N, rid, gap, gp)
        n = max(2, int(ln.length / STEP))
        P = np.array([ln.interpolate(t, normalized=True).coords[0] for t in np.linspace(0, 1, n)])
        _ta = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
        sp = np.interp([gp.project(Point(q)) for q in P], _ta, S)
        dist = np.array([gp.distance(Point(q)) for q in P])
        ok = (sp >= s0) & (sp <= s1) & (dist < 150)
        best, cur = (0, 0), None  # the longest run of consecutive ok points
        for i, o in enumerate(np.r_[ok, False]):
            if o and cur is None:
                cur = i
            if not o and cur is not None:
                if i - cur > best[1] - best[0]:
                    best = (cur, i)
                cur = None
        Q, sq = P[best[0] : best[1]], sp[best[0] : best[1]]
        if len(Q) < 2:
            continue
        if sq[-1] < sq[0]:
            Q, sq = Q[::-1], sq[::-1]
        pieces.append((sq.mean(), Q, sq))
    # the first road: its stretch beside the run; every next road: from where the chain ends to the point level with
    # the run's end (s1), the shorter way round (rings), so a ring road never hands the wall to its far side
    from shapely.ops import substring

    first = pieces[0][1]
    out = first
    Lgp = np.c_[-np.gradient(C, axis=0)[:, 1], np.gradient(C, axis=0)[:, 0]]
    Lgp /= np.linalg.norm(Lgp, axis=1, keepdims=True)
    i1 = min(np.searchsorted(S, s1), len(C) - 1)
    sgn = 1.0 if side == "left" else -1.0
    for rid in spec["follow_roads"][1:]:
        ln = _road_side_line(N, rid, gap, gp)
        a = ln.project(Point(out[-1]))
        target = LineString([C[i1], C[i1] + sgn * Lgp[i1] * 150]).intersection(ln)
        b = (
            ln.project(
                target if target.geom_type == "Point" else min(getattr(target, "geoms", [target]), key=lambda g: g.distance(Point(C[i1])))
            )
            if not target.is_empty
            else ln.project(Point(C[i1]))
        )
        lo, hi = min(a, b), max(a, b)
        seg = substring(ln, lo, hi)
        if ln.is_ring and hi - lo > ln.length / 2:  # the other way round a closed road is shorter
            seg = LineString(list(substring(ln, hi, ln.length).coords) + list(substring(ln, 0, lo).coords)[1:])
            seg = LineString(seg.coords[::-1]) if False else seg
        Q = np.array(seg.coords)
        if np.linalg.norm(Q[0] - out[-1]) > np.linalg.norm(Q[-1] - out[-1]):
            Q = Q[::-1]
        ls = LineString(Q)
        n = max(2, int(ls.length / STEP))
        Q = np.array([ls.interpolate(t, normalized=True).coords[0] for t in np.linspace(0, 1, n)])
        out = np.r_[out, np.linspace(out[-1], Q[0], max(2, int(np.linalg.norm(Q[0] - out[-1]) / STEP)))[1:-1], Q]
    return out


def _d_of(spec, bands, ss):
    if isinstance(spec, dict):
        b = bands[spec["band"]]
        return GND._knots(b[spec.get("edge", "d1")], ss) + spec.get("gap", 0.0)
    return GND._knots(spec, ss)


def _clear(P, own, near=1.0, room=1.6, reach=8.0):
    """a wall whose end comes within `near` m of a layout's own road: the end is cut back until it stands `room` m away; which ends were cut"""
    import shapely

    cut = []
    for e in ("start", "end"):
        Q = P if e == "start" else P[::-1]
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))]
        d = shapely.distance(shapely.points(Q), own)
        k = u <= reach
        if d[k].min() < near:
            i = int(np.flatnonzero(k & (d < room))[-1]) + 1
            if len(Q) - i >= 4:
                Q = Q[i:]
                cut.append(e)
        P = Q if e == "start" else Q[::-1]
    return P, cut


def lines(N, layout=None):
    from frame import to_m, height

    B = json.loads((V2 / "barriers.json").read_text())
    bands = {b["id"]: b for b in json.loads((V2 / "ground.json").read_text())["edge_bands"]}
    C, S, L = GND._frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    race = {k for k, r in N["roads"].items() if k == "GP" or k.startswith("C_") or k == "PIT"}
    service = unary_union([wkt.loads(r["poly"]) for k, r in N["roads"].items() if k not in race and not k.startswith("APRON")])
    import shapely

    _race_u = unary_union([wkt.loads(N["roads"][k]["poly"]) for k in race])
    shapely.prepare(_race_u)
    _pav = unary_union([wkt.loads(v["poly"]) for v in N["roads"].values()])
    out, prev = [], None
    own = None
    if layout:  # another layout's own road: a wall ends clear of it
        import layout as _LYM

        own = _LYM.load(layout, N).region.buffer(0).difference(wkt.loads(N["roads"]["GP"]["poly"]).buffer(0.3)).buffer(-0.2).buffer(0.2)
        shapely.prepare(own)
    for r in B["runs"]:
        if r.get("only_layout") and r["only_layout"] != (layout or "shanghai"):
            continue  # e.g. the link closure: GP only
        ss = np.arange(r["s0"], r["s1"] + 1e-9, STEP)
        sg = 1.0 if r["side"] == "left" else -1.0
        c = np.stack([np.interp(ss, S, C[:, j]) for j in (0, 1)], 1)
        n = np.stack([np.interp(ss, S, L[:, j]) for j in (0, 1)], 1)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        if isinstance(r["d"], dict) and "pts" in r["d"]:  # a wall drawn by hand (an enclosure: the lawn inside T1)
            from smooth_curve import smooth_curve

            if r.get("exact"):  # a finished line: stands exactly where it is drawn
                P = np.array(r["d"]["pts"], float)
                _u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
                _v = np.linspace(0, _u[-1], max(2, int(round(_u[-1] / STEP)) + 1))
                P = np.stack([np.interp(_v, _u, P[:, k]) for k in (0, 1)], 1)
            else:
                P = smooth_curve(r["d"]["pts"], closed=False, tol=0.3, step=STEP)
            Tn = np.gradient(P, axis=0)
            Tn /= np.linalg.norm(Tn, axis=1, keepdims=True)
            Ln = np.c_[-Tn[:, 1], Tn[:, 0]]
            if "body_towards" in r["d"]:
                away = np.array(r["d"]["body_towards"], float) - P
            else:  # automatic: the body is away from the nearest race road
                # (J2: the pit wall and four link closures faced the pit lane / the link road) a drawn run
                # faces the GP: its body away from the nearest GP centre point (body_towards overrides)
                from scipy.spatial import cKDTree as _KD

                _race_pts = np.array(N["roads"]["GP"]["centre"])
                _j = _KD(_race_pts).query(P)[1]
                away = P - _race_pts[_j]
            r = {**r, "side": "left" if float(np.mean((away * Ln).sum(1))) > 0 else "right"}  # the body on the travel's left: "left"
        elif isinstance(r["d"], dict) and "follow_roads" in r["d"]:
            P = road_chain(N, r["d"], r["s0"], r["s1"], r["side"])
        else:
            dd = (
                _follow(r["d"], ss, C, S, L, W, sg, service)
                if isinstance(r["d"], dict) and "follow_road" in r["d"]
                else _d_of(r["d"], bands, ss)
            )
            P = c + sg * n * (np.interp(ss, S, W) / 2 + dd)[:, None]  # working frame
        if r.get("join_prev") and prev is not None:  # bridge from the previous run's end (one wall)
            a, b = prev[-1], P[0]
            k = max(2, int(np.linalg.norm(b - a) / STEP))
            P = np.r_[np.linspace(a, b, k)[:-1], P]
        prev = P
        if own is not None and not own.is_empty:
            P, cut = _clear(P, own)
            if cut:
                r = {**r, "open_ends": [e for e in r.get("open_ends", []) if e not in cut]}
                print(f"  {r['id']}: {' and '.join(cut)} cut back from the layout's road")
        # gates: where a service road crosses the line
        ln = LineString(P)
        gates = []
        for g in [service.intersection(ln)] if not service.is_empty else []:
            for part in getattr(g, "geoms", [g]):
                if part.is_empty or part.length < 1.0:
                    continue
                mid = part.interpolate(0.5, normalized=True)
                gates.append((float(ln.project(mid)), max(GATE_W, part.length + 1.0)))  # a road crossing at a slant needs a wider gap
        # (service roads are closed off by the barrier, removable panels; a gap only where footage shows a
        # gate) a hand-designed run (road_gates: false) keeps its line whole across service roads
        if r.get("road_gates") is False:
            gates = []
        # a gate within 6 m of a run's end leaves a stub of wall: the run ends at the road instead
        _sl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
        for g, gw in sorted(gates):
            if g - gw / 2 < 6.0:
                P = P[np.searchsorted(_sl, g + gw / 2) :]
                break
        for g, gw in sorted(gates, reverse=True):
            if g + gw / 2 > _sl[-1] - 6.0:
                P = P[: np.searchsorted(_sl, g - gw / 2)]
                break
        ln = LineString(P)
        gates = []
        for g in [service.intersection(ln)] if not service.is_empty and r.get("road_gates") is not False else []:
            for part in getattr(g, "geoms", [g]):
                if part.is_empty or part.length < 1.0:
                    continue
                mid = part.interpolate(0.5, normalized=True)
                gates.append((float(ln.project(mid)), max(GATE_W, part.length + 1.0)))
        # the back face: where a racing road lies behind the barrier too (within 40 m: the T1 outer fence seen
        # from T3, a wall between two legs of the lap), that face is clad as well (onboard 2024 f44: boarded from T3)
        Tb = np.gradient(P, axis=0)
        Tb /= np.linalg.norm(Tb, axis=1, keepdims=True)
        Lb = np.c_[-Tb[:, 1], Tb[:, 0]]
        bk = Lb if r["side"] == "left" else -Lb
        back = np.zeros(len(P), bool)
        for dd in np.arange(2.0, 40.1, 2.0):
            back |= shapely.contains_xy(_race_u, *(P + bk * dd).T)
        back = np.convolve(back.astype(float), np.ones(9), "same") > 0  # bridge single misses
        if r.get("plain_back"):
            back[:] = False  # bare concrete behind (race laps 1, 11, 12 of 2024 from above)
        # exposed ends: a wall end (run end, or the edge of a gate gap) within 15 m of a racing surface that cars
        # run towards gets a TecPro attenuator (3 blocks): run ends -> extended on along the line, gate edges -> along
        # the wall's track face up to the edge (the gap stays clear)
        sl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
        caps = []

        def _trav(q):
            j = int(np.argmin(np.linalg.norm(C - q, axis=1)))
            t_ = C[min(j + 1, len(C) - 1)] - C[max(j - 1, 0)]
            return t_ / np.linalg.norm(t_)

        cand = [(0.0, -1, "extend"), (sl[-1], 1, "extend")]
        for g, gw in gates:
            cand += [(g - gw / 2, 1, "face"), (g + gw / 2, -1, "face")]
        opn = set(r.get("open_ends", []))  # ends where the wall runs on into the next section's barrier stage: no cap
        for sc, dr, mode in cand:
            if not (0 <= sc <= sl[-1]):
                continue
            if mode == "extend" and (("start" in opn and sc == 0.0) or ("end" in opn and sc == sl[-1])):
                continue
            j = min(np.searchsorted(sl, sc), len(P) - 1)
            q = P[j]
            if _race_u.distance(Point(q)) >= 15.0:
                continue
            u = Tb[j] * dr  # outward along the line, past the end
            if float(u @ _trav(q)) < 0.3:
                if mode == "extend" and _pav.intersects(LineString([q, q + u * 4.2]).buffer(0.35)):
                    mode = "face"  # never out onto a road
                caps.append({"s": round(float(sc), 2), "dir": dr, "mode": mode})
        # (pole onboard pd13 + race_019: the T1 entry inside wall's end, at the lawn's SW opening, carries an orange
        # TecPro stack in plain view though its end points along the traffic) caps a run's design asks for (force_caps)
        for fc in r.get("force_caps", []):
            sc, dr = (0.0, -1) if fc["at"] == "start" else (round(float(sl[-1]), 2), 1)
            caps = [c for c in caps if abs(c["s"] - sc) > 0.5] + [
                {
                    "s": sc,
                    "dir": dr,
                    "mode": fc["mode"],
                    "n": int(fc.get("n", 1)),
                    "keep": True,
                    **({"len": float(fc["len"])} if "len" in fc else {}),
                }
            ]
        Pm = to_m(P)
        h = height(Pm)
        side = r["side"]  # the track is on the run's right if it is left of the track
        out.append(
            {
                "id": r["id"],
                "type": r["type"],
                "side": side,
                "boards": r.get("boards", []),
                "banners": r.get("banners", []),
                "pts": [[float(x), float(z), float(-y)] for (x, y), z in zip(Pm, h)],  # glTF: x east, y up, z = -north
                "back": [bool(x) for x in back],
                "caps": caps,
                "belt": r.get("belt"),
                **{
                    k: r[k]
                    for k in (
                        "apart",
                        "lead",
                        "brace",
                        "low_posts",
                        "fence_h",
                        "rear",
                        "fence_gap",
                        "hang",
                        "upper_span",
                        "tyre_c",
                        "wall_c",
                        "rail",
                        "rail_ps",
                        "bare_back",
                        "cloth",
                        "tyre_depth",
                        "gap",
                        "lift",
                        "wall_on_line",
                        "joint_start",
                        "tall",
                        "upper",
                        "posts",
                        "cap_c",
                        "runs_on",
                        "runs_into",
                        "post0",
                        "exact",
                        "top_rail",
                        "cap_look",
                        "cover",
                        "breaks",
                        "back_open",
                        "wall_h",
                        "fence",
                        "strips",
                        "guys",
                    )
                    if k in r
                },
                "slats": [
                    [
                        *(lambda q: (float(q[0, 0]), -float(q[0, 1]), float(q[1, 0]), -float(q[1, 1])))(to_m(np.array([p_, q_], float))),
                        hs_,
                        r_,
                        m_,
                    ]
                    for p_, q_, hs_, r_, m_ in r.get("slats", [])
                ],
                "sleeves": [
                    [float(a_), -float(b_), ln_]
                    for (a_, b_), ln_ in ((to_m(np.array([q_], float))[0], l_) for q_, l_ in r.get("sleeves", []))
                ],
                "start_cap": bool(r.get("start_cap")),
                **(
                    {
                        "against": (lambda A_: [[float(x), float(z), float(-y)] for (x, y), z in zip(A_, height(A_))])(
                            to_m(np.array(r["against"], float))
                        )
                    }
                    if "against" in r
                    else {}
                ),
                "gates": [round(g, 1) for g, _ in sorted(gates)],
                "gate_w": [round(w, 1) for _, w in sorted(gates)],
                "track_on": "right" if side == "left" else "left",
            }
        )
    return _join(out)


JOIN_R = 2.5  # (corners with a gap between the two runs' ends, walls overlapping at a joint)

EASE_L = 5.0  # m over which a run bends to meet its neighbour


def _ease(Pk, e, delta, L=EASE_L):
    """move end e of the run by delta, the move
    fading out smoothly (cosine) over the run's last L m, so the line bends in instead of kinking at the tip"""
    Pk = np.array(Pk, float)
    seg = np.linalg.norm(np.diff(Pk[:, [0, 2]], axis=0), axis=1)
    sl = np.r_[0, np.cumsum(seg)]
    t = sl if e == 0 else sl[-1] - sl
    w = 0.5 * (1 + np.cos(np.pi * np.clip(t / L, 0, 1)))
    return Pk + w[:, None] * np.asarray(delta, float)[None]


def _join(out):
    """make neighbouring runs meet, lap-wide: an end within JOIN_R of another run's end -> both ends to their midpoint
    (a closed corner or a straight board change; no end caps there); an end within JOIN_R of another run's line (not its
    end) -> the run is trimmed where it overlaps that run (< 0.6 m) and ends on its face. Ends left open on purpose
    (staggered openings, open_ends) are farther apart than JOIN_R and stay as they are."""
    from shapely.geometry import LineString, Point

    P = [np.array(r["pts"], float) for r in out]

    def xz(a):
        return a[..., [0, 2]]

    moved = 0
    # 1) end against another run's face (overlaps trimmed)
    for k in range(len(out)):
        if out[k].get("exact"):
            continue
        for e in (0, -1):
            q = xz(P[k][e])
            for j in range(len(out)):
                if j == k or len(P[j]) < 2:
                    continue
                Lj = LineString(xz(P[j]))
                if Lj.distance(Point(q)) >= 0.6:
                    continue  # only real overlaps / touching ends (staggers stay)
                if min(np.linalg.norm(q - xz(P[j][0])), np.linalg.norm(q - xz(P[j][-1]))) < 0.05:
                    continue  # joined already
                dd = np.array([Lj.distance(Point(x)) for x in xz(P[k])])
                idx = np.arange(len(P[k])) if e == 0 else np.arange(len(P[k]))[::-1]
                cut = 0
                for t in idx:  # walk in from this end while overlapping
                    if dd[t] < 0.6:
                        cut += 1
                    else:
                        break
                if cut >= len(P[k]) - 1:
                    continue
                keep = P[k][cut:] if e == 0 else P[k][: len(P[k]) - cut]
                tip = keep[0] if e == 0 else keep[-1]
                pr = Lj.interpolate(Lj.project(Point(xz(tip))))
                new = np.array([pr.x, tip[1], pr.y])
                if np.linalg.norm(xz(new) - xz(tip)) > JOIN_R:
                    continue
                L0 = float(np.sum(np.linalg.norm(np.diff(xz(P[k]), axis=0), axis=1)))
                P[k] = _ease(keep.copy(), e, new - tip)  # bend in over EASE_L, no hook at the tip
                if e == 0:  # positions along the run shift with its start
                    sh = float(np.sum(np.linalg.norm(np.diff(xz(P[k]), axis=0), axis=1))) - L0
                    out[k]["caps"] = [{**c, "s": round(c["s"] + sh, 2)} for c in out[k].get("caps", [])]
                    out[k]["gates"] = [round(g + sh, 1) for g in out[k].get("gates", [])]
                n0 = len(out[k]["pts"])
                out[k]["back"] = out[k]["back"][cut:] if e == 0 else out[k]["back"][: n0 - cut]
                sl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xz(P[k]), axis=0), axis=1))]
                at = 0.0 if e == 0 else sl[-1]
                out[k]["caps"] = [c for c in out[k].get("caps", []) if c.get("keep") or abs(c["s"] - at) > 1.0]
                moved += 1
                break
    # 2) end to end (every real opening is 5-10 m wide; nothing under JOIN_R is one)
    ends = [(k, e) for k in range(len(out)) for e in (0, -1) if len(P[k]) > 1]
    for a in range(len(ends)):
        for b in range(a + 1, len(ends)):
            (k1, e1), (k2, e2) = ends[a], ends[b]
            if k1 == k2 or (out[k1].get("exact") and out[k2].get("exact")):
                continue
            d = np.linalg.norm(xz(P[k1][e1]) - xz(P[k2][e2]))
            if 1e-3 < d < JOIN_R:
                m = (P[k1][e1] + P[k2][e2]) / 2
                moved += 1
                P[k1] = _ease(P[k1], e1, m - P[k1][e1])
                P[k2] = _ease(P[k2], e2, m - P[k2][e2])
                for k, e in ((k1, e1), (k2, e2)):
                    sl = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xz(P[k]), axis=0), axis=1))]
                    at = 0.0 if e == 0 else sl[-1]
                    out[k]["caps"] = [c for c in out[k].get("caps", []) if c.get("keep") or abs(c["s"] - at) > 1.0]
    # an end that touches another wall is no open end: no orange block in the middle of a wall
    LS = [LineString(xz(p)) if len(p) > 1 else None for p in P]
    for k in range(len(out)):
        if LS[k] is None:
            continue
        hit = lambda q: any(j != k and LS[j] is not None and LS[j].distance(q) < 0.3 for j in range(len(out)))
        out[k]["caps"] = [c for c in out[k].get("caps", []) if not (c["mode"] == "extend" and hit(LS[k].interpolate(c["s"])))]
    for k, r in enumerate(out):
        r["pts"] = P[k].round(3).tolist()
    print(f"  barrier joints: {moved} ends joined / trimmed")
    return out


if __name__ == "__main__":
    N = json.loads((V2 / "out/roads2d.json").read_text())
    L_ = lines(N)
    paved = wkt.loads(N["network"])
    for r in L_:
        print(f"{r['id']:10s} {r['type']:10s} {len(r['pts']):5d} pts  gates at {r['gates']}")
    (V2 / "out/barrier_lines.json").write_text(json.dumps(L_))
    print("->", V2 / "out/barrier_lines.json")
