"""v2 milestone 1: the road network of every layout, in 2D (working frame, metres).
roads.json -> each road = smooth centreline (smooth_curve.py) + width (constant or [[t, w], ...] with
t = 0..1 along the road) -> polygon; all roads unioned; at each junction the corners are filleted (closing with
radius 'fillet' inside a disc round the junction point only, so parallel roads never fuse; a road's "fillet":
{"start": r, "end": r} sets the real corner radius at its ends, default 9 m at the GP, 5 m elsewhere).
Writes v2/out/roads2d.json (one polygon per road + the network outline).
   python3 roads2d.py"""

import json, os
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
SH = V2.parent
from smooth_curve import smooth_curve
from shapely.geometry import Polygon, Point, LineString
from shapely.ops import unary_union

R = json.loads((V2 / "roads.json").read_text())


def gp_centre():
    F = json.loads((SH / "data/track_fit.json").read_text())
    C = np.stack([F["x"], F["y"]], 1)
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    r = np.stack([t[:, 1], -t[:, 0]], 1)
    wl, wr = np.array(F["w_left"]), np.array(F["w_right"])
    return C + r * ((wr - wl) / 2)[:, None], (wl + wr), True


SPLICE_BLEND = 12.0  # m: a hand-drawn edge eased into the road's own edge


def road_geom(rd):
    if rd.get("outline"):  # an area given by its designed boundary (e.g. a merge taper by an island)
        O = np.array(rd["outline"], float)
        return O, np.zeros(len(O)), Polygon(O).buffer(0)
    if rd.get("source") == "track_fit":
        C, W, closed = gp_centre()
    else:
        closed = bool(rd.get("closed"))
        C = smooth_curve(rd["pts"], closed=closed, tol=rd.get("tol", 0.6), step=1.0)
        w = rd["width"]
        if isinstance(w, (int, float)):
            W = np.full(len(C), float(w))
        else:
            k = np.array(w, float)
            u = np.linspace(0, 1, len(C))
            W = np.interp(u, k[:, 0], k[:, 1])
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    r = np.stack([t[:, 1], -t[:, 0]], 1)
    L, Rr = C - r * (W / 2)[:, None], C + r * (W / 2)[:, None]
    for tp in rd.get("taper_edge", []):  # one edge closes onto the other over the last / first m metres
        sa = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
        d = (sa[-1] - sa) if tp["at"] == "end" else sa
        k = np.clip(d / tp["m"], 0, 1)
        k = k * k * (3 - 2 * k)
        if tp["edge"] == "R":
            Rr = L + (Rr - L) * k[:, None]
        else:
            L = Rr + (L - Rr) * k[:, None]
    _hes = rd.get("hand_edges")
    _hes = [] if not _hes else (_hes if isinstance(_hes, list) else [_hes])
    for he in sorted(_hes, key=lambda h: h.get("at") == "start"):  # edges drawn by hand (an end part first, then a start part)
        sa = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
        i0 = int(np.argmin(np.abs(sa - he["s"])))
        HL, HR = np.array(he["left"], float), np.array(he["right"], float)

        def _at(P, u_):
            s_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
            s_ /= s_[-1]
            return np.c_[np.interp(u_, s_, P[:, 0]), np.interp(u_, s_, P[:, 1])]

        k = int(max(np.linalg.norm(np.diff(HL, axis=0), axis=1).sum(), np.linalg.norm(np.diff(HR, axis=0), axis=1).sum()))
        u_ = np.linspace(0, 1, max(k, 2))
        mL, mR = _at(HL, u_), _at(HR, u_)

        # (a kink felt before West Long's hairpin) a hand edge that does not leave the
        # road's own edge tangentially kinked at the splice (5.8 / 3.4 deg): over its first SPLICE_BLEND m (the end next to
        # the road) it is blended from where the road's edge would have run into the hand-drawn line (smoothstep)
        def _blend(H, E, j0, toward_end):
            H = H.copy()
            dH = np.r_[0, np.cumsum(np.linalg.norm(np.diff(H, axis=0), axis=1))]
            sE = np.r_[0, np.cumsum(np.linalg.norm(np.diff(E, axis=0), axis=1))]
            for q in range(len(H)):
                dq = dH[q] if toward_end else dH[-1] - dH[q]
                if dq >= SPLICE_BLEND:
                    continue
                se = sE[j0] + dq if toward_end else sE[j0] - dq
                if not (0 <= se <= sE[-1]):
                    continue
                ep = np.array([np.interp(se, sE, E[:, 0]), np.interp(se, sE, E[:, 1])])
                u = dq / SPLICE_BLEND
                w = u * u * (3 - 2 * u)
                H[q] = (1 - w) * ep + w * H[q]
            return H

        if he.get("at") == "start":
            HL, HR = _blend(HL, L, i0, False), _blend(HR, Rr, i0, False)
        else:
            HL, HR = _blend(HL, L, i0, True), _blend(HR, Rr, i0, True)
        mL, mR = _at(HL, u_), _at(HR, u_)
        if he.get("at") == "start":  # hand edges replace the road's start up to station s
            L, Rr = np.r_[HL, L[i0 + 1 :]], np.r_[HR, Rr[i0 + 1 :]]
            C = np.r_[(mL + mR) / 2, C[i0 + 1 :]]
            W = np.r_[np.linalg.norm(mL - mR, axis=1), W[i0 + 1 :]]
        else:
            L, Rr = np.r_[L[:i0], HL], np.r_[Rr[:i0], HR]
            C = np.r_[C[:i0], (mL + mR) / 2]
            W = np.r_[W[:i0], np.linalg.norm(mL - mR, axis=1)]
    if rd.get("source") == "track_fit":  # explicit edge lines where centre +- width cannot follow the real edge (T14 tip)
        F_ = json.loads((SH / "data/track_fit.json").read_text())
        s_ = np.array(F_["s"])
        for eo in F_.get("edge_override", []):
            i0, i1 = int(np.argmin(np.abs(s_ - eo["s0"]))), int(np.argmin(np.abs(s_ - eo["s1"])))

            def splice(E, O):
                O = np.array(O)
                k0 = int(np.argmin(np.linalg.norm(O - E[i0], axis=1)))
                k1 = int(np.argmin(np.linalg.norm(O - E[i1], axis=1)))
                return np.r_[E[:i0], O[k0 : k1 + 1], E[i1 + 1 :]]

            L, Rr = splice(L, eo["left"]), splice(Rr, eo["right"])
    if closed:
        pa, pb = Polygon(np.r_[Rr, Rr[:1]]).buffer(0), Polygon(np.r_[L, L[:1]]).buffer(0)
        poly = pa.difference(pb) if pb.area < pa.area else pb.difference(pa)
    else:
        poly = Polygon(np.r_[L, Rr[::-1]])
    return C, W, poly.buffer(0)


geo = {rd["id"]: road_geom(rd) for rd in R["roads"]}
for rd in R["roads"]:  # a route that only paves part of itself (e.g. route A: the crossover);
    po = rd.get("pave_own")  # elsewhere it is driven on other roads' paving, so clip it to them
    if not po:
        continue
    C, W, poly = geo[rd["id"]]
    s_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
    m = (s_ >= po[0]) & (s_ <= po[1])
    t_ = np.gradient(C, axis=0)
    t_ /= np.linalg.norm(t_, axis=1, keepdims=True)
    r_ = np.stack([t_[:, 1], -t_[:, 0]], 1)
    own = Polygon(np.r_[(C - r_ * (W / 2)[:, None])[m], (C + r_ * (W / 2)[:, None])[m][::-1]]).buffer(0)
    rest = unary_union([g[2] for k, g in geo.items() if k != rd["id"]])
    geo[rd["id"]] = (C, W, unary_union([own, poly.intersection(rest.buffer(0.05))]).buffer(0))
import junctions as JD  # designed side-road junctions (continuations, snapping, corners)
from shapely.geometry import box as _box
from shapely import affinity as _aff

CLEAR = 3.0  # a side road's dead end stops square, 3 m clear of
_race = unary_union([g[2] for k, g in geo.items() if not JD.is_side(k)])  # the race roads and the pit lane (it never cuts into them)
for rd in R["roads"]:
    k = rd["id"]
    if not JD.is_side(k) or k not in geo or not rd.get("no_auto_junction"):
        continue
    C, W, poly = geo[k]
    S_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
    for which in (0, 1):
        if not rd["no_auto_junction"][which]:
            continue
        end_pt = Point(C[0] if which == 0 else C[-1])  # only the race road(s) this end runs into
        tgt = unary_union([g[2] for kk, g in geo.items() if not JD.is_side(kk) and g[2].distance(end_pt) < CLEAR + 1])
        if tgt.is_empty:
            continue
        order = range(len(C)) if which == 0 else range(len(C) - 1, -1, -1)
        cut = None
        for i in order:
            j = min(max(i, 1), len(C) - 2)
            t = C[j + 1] - C[j - 1]
            t /= np.linalg.norm(t)
            n = np.array([-t[1], t[0]])
            seg = LineString([C[i] - n * (W[i] / 2 + 0.5), C[i] + n * (W[i] / 2 + 0.5)])
            if seg.distance(tgt) >= CLEAR:
                cut = (i, t)
                break
            if abs(S_[i] - S_[0 if which == 0 else -1]) > 40:
                break
        if cut is None or cut[0] == (0 if which == 0 else len(C) - 1):
            continue
        i, t = cut
        ang = np.degrees(np.arctan2(t[1], t[0]))
        keep = _box(0, -500, 1000, 500) if which == 0 else _box(-1000, -500, 0, 500)  # the part on the road's side of station i
        half = _aff.translate(_aff.rotate(keep, ang, origin=(0, 0)), *C[i])
        poly = poly.intersection(half).buffer(0)
        C = C[i:] if which == 0 else C[: i + 1]
        W = W[i:] if which == 0 else W[: i + 1]
        print(
            f"  {k} {'start' if which == 0 else 'end'}: stops square {CLEAR:.0f} m clear of the race roads ({S_[i] if which == 0 else S_[-1] - S_[i]:.1f} m cut)"
        )
        S_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
    geo[k] = (C, W, poly)
FIL, JDES, HANDLED, SNAPS = JD.design(R, geo)
net = unary_union([g[2] for g in geo.values()] + [f["poly"] for f in FIL])
# junctions: every road end that touches another road (auto) + any listed by hand; fillet radius by what meets what
juncs = list(R.get("junctions", []))
for rd in R["roads"]:
    if rd.get("closed") or rd.get("source") == "track_fit" or rd.get("outline"):
        continue
    C = geo[rd["id"]][0]
    for k_, (which, end) in enumerate((("start", C[0]), ("end", C[-1]))):
        if rd.get("no_auto_junction") and rd["no_auto_junction"][k_]:
            continue  # a square dead end: no fillet
        others = [k for k, g in geo.items() if k != rd["id"] and g[2].distance(Point(end)) < 3.0]
        if (rd["id"], which) in HANDLED and all(JD.is_side(o) for o in others):
            continue  # designed in junctions.py
        if others:
            big = "GP" in others
            fo = rd.get("fillet", {}).get(which)  # per-road override: the real corner radius at that junction
            juncs.append(
                {
                    "xy": end.tolist(),
                    "radius": 30.0 if big else 18.0,
                    "fillet": fo if fo is not None else (9.0 if big else 5.0),
                    "roads": [rd["id"]] + others,
                }
            )
for j in juncs:  # fillets only inside each junction's disc
    disc = Point(j["xy"]).buffer(j.get("radius", 25.0))
    f = j.get("fillet", 6.0)
    own = unary_union([geo[k][2] for k in j["roads"] if k in geo]) if j.get("roads") else net  # only the roads that meet here
    local = own.intersection(disc.buffer(f * 2)).buffer(f, join_style=1).buffer(-f, join_style=1)
    net = unary_union([net, local.intersection(disc)])
# (grass poking through at the pit exit) where two roads merge at a shallow angle the grass between
# them ran out to a thin wedge (0.3-0.7 m wide over 4-14 m, the pit exit, moto T6, T11-T13, the paddock): real merges end
# the grass in a blunt nose. Every gap between two roads narrower than SLIVER_M is paved, given to the road that merges
# (paving only, in the network; junctions.surfaces gives it the surface of the race road it touches).
# only these road pairs:
SLIVER_PAIRS = [("PIT", "APRON_PIT_WORKING")]
SLIVER_M = float(os.environ.get("SLIVER_M", 1.2))  # SLIVER_M=0: off (before/after views)
_gaps = net.buffer(SLIVER_M / 2, join_style=2).buffer(-SLIVER_M / 2, join_style=2).difference(net)
_nf = 0
for _g in getattr(_gaps, "geoms", [_gaps]):
    if _g.area < 0.02:
        continue
    _touch = sorted(((geo[k][2].intersection(_g.buffer(0.05)).area, k) for k in geo if geo[k][2].distance(_g) < 0.05), reverse=True)
    _own = [k for a, k in _touch if k != "GP" and a > 0]
    if len({k for _, k in _touch}) < 2 or not _own:
        continue
    if not any(set(pr) <= {k for _, k in _touch} for pr in SLIVER_PAIRS):
        continue  # only where it looked wrong
    net = unary_union([net, _g.buffer(0.01)])
    _nf += 1  # paving only: the roads' own outlines (and so their edge lines) stay
    # as they were (first try gave the wedge to the merging road: its line then jogged round it); the lines still meet at the
    # original tip with asphalt behind them, as a painted gore does
print(f"  merge slivers paved: {_nf} (gaps under {SLIVER_M} m between two roads)")
out = {
    "junctions": juncs,
    "designed_junctions": JDES,
    "snaps": SNAPS,
    "fillets": [{"owner": f["owner"], "at": f["at"], "poly": f["poly"].wkt} for f in FIL],
    "roads": {k: {"centre": np.round(g[0], 2).tolist(), "width": np.round(g[1], 2).tolist(), "poly": g[2].wkt} for k, g in geo.items()},
    "network": net.wkt,
}
(V2 / "out").mkdir(exist_ok=True)
(V2 / "out/roads2d.json").write_text(json.dumps(out))
print(f"{len(geo)} roads; network area {net.area:.0f} m2; " + ", ".join(f"{k} {LineString(g[0]).length:.0f} m" for k, g in geo.items()))
