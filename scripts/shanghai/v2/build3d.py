"""v2 3D model: the 2D road network (v2/out/roads2d.json) -> a GLB in the form upstream's original-circuit builder
(scripts/tracks/build_blender_track.py) reads: named surface meshes (Road, PitLane, Runoff..., Grass...), loose-edge
helpers Track_Centreline (closed, round the GP) and Track_PitLane (entry -> exit), and a Track_Start node whose local
+Y points the way the cars go. The builder then makes the colliders, track_data.json, the pit lane and the lines.

Frame: the working (TUM) frame -> true local metres (frame.to_m), then glTF
X = east, Y = up, Z = -north. Heights: the measured lap profile (data/elevation_profile.json, OpenF1 car heights)
along the GP, carried to every other surface by inverse-distance weighting of the nearest GP stations.
Surfaces are made DISJOINT (each paved area belongs to exactly one mesh; grass has holes for all of them), so nothing
is coplanar; the race road sits at 0 and everything else a few mm lower, never above it.
Everything is triangulated per 10 m grid cell (constrained Delaunay) so no triangle spans far over the terrain.
   python3 v2/build3d.py OUT.glb   (writes OUT.json settings next to it)"""

import io, json, struct, sys
from PIL import Image
from pathlib import Path
import numpy as np
import shapely
from clip import clip_rect
from memo import memo, src, key as key_of  # what did not change since the last build is not worked out again
from shapely import wkt
from shapely.geometry import box, Polygon
from shapely.ops import unary_union
from scipy.spatial import cKDTree

V2 = Path(__file__).resolve().parent
SH = V2.parent
DATA = SH / "data"
OUT = Path(sys.argv[1])
OUT.parent.mkdir(parents=True, exist_ok=True)
SEG = 1.0
DZ = {"road": 0.0, "pit": 0.0, "runoff": 0.0, "side": 0.0, "grass": 0.0}  # disjoint surfaces on one height field

# ---- frame -------------------------------------------------------------------------------------------------------
from frame import to_m, mgeom, wl, wr, gt, gr, GC, gs, LAP, height  # shared with track_data_post.py

# ---- inputs ------------------------------------------------------------------------------------------------------
N = json.loads((V2 / "out/roads2d.json").read_text())
R = {r["id"]: r for r in json.loads((V2 / "roads.json").read_text())["roads"]}
# LAYOUT=<key> (v2/layouts.json): an alternate layout, built from the same surfaces as the GP; only its lap, physics
# tags, resolution zone, pit route and settings differ (v2/layout.py). Unset: the GP.
import os

LAYOUT = os.environ.get("LAYOUT") or None
if LAYOUT:
    import layout as _LYM

    LY = _LYM.load(LAYOUT, N)
    print(f"  layout {LAYOUT}: lap {LY.L:.0f} m (working), legs {[k for k, _, _ in LY.legs]}")
else:
    LY = None


def venue_laps():
    """Every layout's lap paving (working frame), unioned: the zone that is full resolution in EVERY layout's build, so the
    visual meshes come out the same in all of them and scripts/tracks/split-venue-model.mjs can share them. Cached in
    out/venue_laps.json under a hash of its inputs (loading all the layouts takes ~1 min)."""
    import hashlib, layout as _LYM

    key = hashlib.sha256(b"".join((V2 / f).read_bytes() for f in ("out/roads2d.json", "layouts.json", "layout.py"))).hexdigest()
    cache = V2 / "out/venue_laps.json"
    if cache.exists() and json.loads(cache.read_text())["key"] == key:
        return wkt.loads(json.loads(cache.read_text())["laps"])
    keys = json.loads((V2 / "layouts.json").read_text())["layouts"]
    laps = unary_union([_LYM.load(k, N).region for k in keys]).buffer(0)
    cache.write_text(json.dumps({"key": key, "laps": laps.wkt}))
    return laps


polys = {k: mgeom(wkt.loads(v["poly"])).buffer(0) for k, v in N["roads"].items()}
network = mgeom(wkt.loads(N["network"])).buffer(0)
# ---- surfaces, disjoint ------------------------------------------------------------------------------------------
import junctions as JD  # shared with roads2d.py

_L = memo("surfaces", (json.dumps(N, sort_keys=True), repr(R), src("junctions.py")), lambda: JD.surfaces(N, R, wkt))
road, pit, runoff, side_c, side_a = (mgeom(_L[k]).buffer(0) for k in ("road", "pit", "runoff", "side_c", "side_a"))
road = polys["GP"]
taken = unary_union([road, pit, runoff, side_c, side_a]).buffer(0)
# ---- kerbs (v2/kerbs.json: measured runs, offsets from our GP edge = the white line) ---------------------------------
# Red / white blocks of 1 m (counted on the 2024 onboard; the 2025 imagery at 2 px/m aliases them to ~5 m); white line on the track
# side). Each kerb is its own surface (meshes named Kerb_*: upstream's builder makes the physics kerb from them, on the
# shared kerb profile); the road, run-off and ground are cut round them, so nothing is coplanar.
from shapely.geometry import LineString as _LS, Polygon as _Poly
from scipy.ndimage import gaussian_filter1d as _gf
from scipy.ndimage import median_filter as _mf

KB = json.loads((V2 / "kerbs.json").read_text())["runs"]  # stripe length per kerb: kerbs.json "block", else 2.5 m
import kerbs3d  # kerbs along the road's own edge (offset curves)

_EX = json.loads((V2 / "kerbs_extra.json").read_text())["runs"] if (V2 / "kerbs_extra.json").exists() else []
# a kerb run may belong to some layouts only (kerbs.json only_layout / not_layout; e.g. K03 / K03gp at the T3 exit:
# on GP weekend the kerb runs across the closed intermediate link, ignore_roads lets it): those are built on their own,
# emitted as their own meshes (Kerb_L, Deco_Kerb_L, ...) and lie in a layout_local region, so the shared meshes match
_LYK = LAYOUT or "shanghai"


def _klocal(r):
    return bool(r.get("only_layout") or r.get("not_layout"))


def _kmine(r):
    return (not r.get("only_layout") or r["only_layout"] == _LYK) and r.get("not_layout") != _LYK


# a kerb stops only for the race
# layouts' own roads (a layout drives through there); service / paddock / perimeter roads (SR_*) end behind the kerb
_ROADS = {k: wkt.loads(v["poly"]) for k, v in N["roads"].items() if not k.startswith("SR_")}
_CENT = {k: v["centre"] for k, v in N["roads"].items()}
_GPC, _GPP = np.array(N["roads"]["GP"]["centre"]), wkt.loads(N["roads"]["GP"]["poly"])
_K = [k + (False,) for k in kerbs3d.build(_GPC, _GPP, [r for r in KB if not _klocal(r)], extra=_EX, roads=_ROADS, centres=_CENT)]
KLOC_FOOT = []  # every layout-only kerb's footprint (all layouts), metres
for _r in [r for r in KB if _klocal(r)]:
    _out = kerbs3d.build(_GPC, _GPP, [_r], roads={k: v for k, v in _ROADS.items() if k not in _r.get("ignore_roads", [])}, centres=_CENT)
    KLOC_FOOT += [mgeom(_Poly(np.r_[a, b[::-1]]).buffer(0)) for _, a, b, _, _, _ in _out]
    if _kmine(_r):
        _K += [k + (True,) for k in _out]


def _even_ends(I, O, end=8.0, taper=5.0, tip=0.12, joint=(None, None)):
    """every kerb ends the same way: its own width right up to the last 5 m, then one straight taper of the outer edge. `joint`: where another kerb runs on from that end, the width both have there"""
    mI = to_m(I)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(mI, axis=0), axis=1))]
    w_ = np.linalg.norm(O - I, axis=1)
    L_ = u[-1]
    if L_ < 3 * end:
        return O
    ev_ = np.arange(0, L_, 0.5)
    wv_ = np.interp(ev_, u, w_)
    wv_[ev_ < end] = np.median(wv_[(ev_ >= end) & (ev_ < end + 8)])
    wv_[ev_ > L_ - end] = np.median(wv_[(ev_ <= L_ - end) & (ev_ > L_ - end - 8)])
    wv_ = _gf(_mf(wv_, 41, mode="nearest"), 16.0, mode="nearest")
    w_n = np.maximum(w_, 1e-6)
    w_ = np.interp(u, ev_, wv_)  # no step and no waist: the measured width, changing over 20 m and more
    w1 = w_.copy()
    m_ = (u > end) & (u < L_ - end)
    wa, wb = (float(np.median(w_[(u > x) & (u < x + 6)])) for x in (end, L_ - end - 6))
    w1[u <= end] = wa * np.clip(1, 0, 1)
    w1[u >= L_ - end] = wb
    k_ = np.minimum(u / taper if joint[0] is None else 9.0, (L_ - u) / taper if joint[1] is None else 9.0)
    w1 = np.where(k_ < 1, tip + (w1 - tip) * k_, w1)
    for q_, x_ in ((joint[0], u), (joint[1], L_ - u)):
        if q_ is not None:
            f_ = np.clip(1 - x_ / end, 0, 1)
            f_ = f_ * f_ * (3 - 2 * f_)
            w1 = w1 * (1 - f_) + q_ * f_
    n_ = (O - I) / w_n[:, None]
    g_ = w_n < 0.05
    if g_.any():
        n_[g_] = np.stack([np.interp(u[g_], u[~g_], n_[~g_][:, j]) for j in (0, 1)], 1)
        n_ /= np.linalg.norm(n_, axis=1, keepdims=True)
    return I + n_ * w1[:, None]


def _joints(k):
    """the width at each end of a kerb where another one runs straight on from it"""
    I = np.asarray(k[1], float)
    out = []
    for e in (0, -1):
        p = I[e]
        w = None
        for q in _K:
            if q[0] == k[0] or q[0][0] not in "KX":
                continue
            J, P_ = np.asarray(q[1], float), np.asarray(q[2], float)
            for f in (0, -1):
                if np.hypot(*(to_m(J[f : f + 1] if f == 0 else J[-1:])[0] - to_m(p[None])[0])) < 1.5:
                    med = lambda A, B: float(
                        np.median(np.linalg.norm(np.asarray(B, float) - np.asarray(A, float), axis=1)[len(A) // 4 : -max(1, len(A) // 4)])
                    )
                    w = (med(k[1], k[2]) + med(J, P_)) / 2
                    print(f"  kerbs {k[0]} and {q[0]} run into each other, {w:.2f} wide there")
        out.append(w)
    return tuple(out)


_K = [
    (k_[0], k_[1], _even_ends(np.asarray(k_[1], float), np.asarray(k_[2], float), joint=_joints(k_)), *k_[3:]) if k_[0][0] == "K" else k_
    for k_ in _K
]
KERBS = []
KLOCAL = set()
KRUN = {r["id"]: r for r in KB + _EX}
for kid, I, O, _, kind, blk, loc in _K:  # stripes measured along the road-side edge
    mI = to_m(I)
    arc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(mI, axis=0), axis=1))]
    KERBS.append((kid, I, O, arc, kind, blk))
    if loc:
        KLOCAL.add(kid)
(V2 / "out/kerbs_built.json").write_text(
    json.dumps({k: {"inner": a.round(3).tolist(), "outer": b.round(3).tolist(), "kind": t, "block": bl} for k, a, b, _, t, bl in KERBS})
)  # for the top-view check
kerb_poly = unary_union([mgeom(_Poly(np.r_[a, b[::-1]]).buffer(0)) for _, a, b, _, _, _ in KERBS]).buffer(0)


def _setback():
    """the ground between the road and a kerb that stands off it (a run's "off"): tarmac right up to the kerb, part of the road, never what
    the ground happens to be there (grass showed through at the Moto road, pe_025)"""
    out = []
    for kid, I, *_ in KERBS:
        r = KRUN.get(kid.split(".")[0].split("+")[0], {})
        if not r.get("off"):
            continue
        P = to_m(I)
        h = polys[r.get("road", "GP")].boundary
        Q = shapely.get_coordinates(shapely.line_interpolate_point(h, shapely.line_locate_point(h, shapely.points(P))))
        m = np.linalg.norm(P - Q, axis=1) > 0.01
        for i in range(len(P) - 1):
            if m[i] or m[i + 1]:
                out.append(_Poly(np.r_[P[i : i + 2], Q[i : i + 2][::-1]]).buffer(0.03))
    return unary_union(out).buffer(0) if out else _Poly()


road = road.union(_setback().difference(unary_union([pit, runoff, side_c, side_a]))).buffer(0)
road, pit, runoff, side_c, side_a = (g.difference(kerb_poly).buffer(0) for g in (road, pit, runoff, side_c, side_a))
taken = unary_union([taken, kerb_poly]).buffer(0)
print(f"  kerbs: {len(KERBS)} runs, {kerb_poly.area:.0f} m2")
# ---- verge (FIA Appendix O 7.6 + the 2024 pole-lap onboard: ~0.15 m of asphalt between the white line and the
# grass): a strip outside the racing roads' edges, only where grass would touch the line (never over paving or kerbs)
_VG = json.loads((V2 / "lines.json").read_text()).get("verge", {"width": 0.15, "roads": ["GP"]})
_race = unary_union([polys[k] for k in _VG["roads"] if k in polys]).buffer(0)
verge = _race.buffer(_VG["width"], join_style=1).difference(_race).difference(taken).buffer(-0.01).buffer(0.01)
_rc, _ru, _rm = np.array([424.0, 141.2]), np.array([-0.5759, 0.8175]), np.array([0.8175, 0.5759])
RWY_10 = Polygon(
    [_rc + _ru * a + _rm * b * 10.5 for a, b in ((-45, -1), (-45, 1), (45, 1), (45, -1))]
)  # the inner link crosses the old runway: its concrete goes through, without a white line or a verge on it
_v = verge.intersection(RWY_10)
verge = verge.difference(RWY_10)
runoff = unary_union([runoff, _v]).buffer(0)
_t0 = unary_union([taken, _v]).buffer(0)
taken = memo("taken", (_t0, verge), lambda: unary_union([_t0, verge]).buffer(0))
print(f"  verge: {_VG['width']:.2f} m beside {len(_VG['roads'])} racing roads, {verge.area:.0f} m2")
# ---- road markings (v2/markings.py): their own surface, cut out of what they are painted on (nothing coplanar) --------
import markings as MKG

_MK, _GRID, _START = MKG.build(N)
_paved_lines = unary_union([road, pit, runoff])
paint = mgeom(_MK["white"]).buffer(0).intersection(_paved_lines).difference(kerb_poly).difference(RWY_10).buffer(0)
paint_y = mgeom(_MK["yellow"]).buffer(0).intersection(_paved_lines).difference(kerb_poly).difference(paint).buffer(0)
pit0 = pit  # before the paint cut (physics: what a line is painted on)
road, pit, runoff = (g.difference(paint).difference(paint_y).buffer(0) for g in (road, pit, runoff))
# (race_2026_82) the pit lane in its three materials: the dark fast lane, the painted strip, the garages' pale concrete
_ps = MKG.pit_strip(N)
PITS = {k: mgeom(_ps[k]).buffer(0).intersection(pit).buffer(0) for k in ("paint_green", "paint_blue")}
pit = pit.difference(unary_union(list(PITS.values()))).buffer(0)
PITS["concrete"] = (
    pit.intersection(polys["APRON_PIT_WORKING"].buffer(0.05))
    .difference(unary_union([polys[k] for k in ("PIT", "APRON_PIT_EXIT") if k in polys]))
    .buffer(0)
)
pit = pit.difference(PITS["concrete"]).buffer(0)
PIT_NAMES = {"concrete": "PitLane_Concrete", "paint_green": "PitLane_Paint_Green", "paint_blue": "PitLane_Paint_Blue"}
print(f"  paint: white {paint.area:.0f} m2, yellow {paint_y.area:.1f} m2")
from site_edge import OUT as OUT_

x0, y0, x1, y1 = network.bounds
ground = box(x0 - OUT_, y0 - OUT_, x1 + OUT_, y1 + OUT_).difference(taken).buffer(0)
# ---- ground dressing (gravel traps, asphalt / concrete run-off, painted run-off, tyre-wall bases; v2/ground.py):
# each area only takes ground that would be grass (paving, kerbs and the verge always win), so nothing overlaps
import ground as GND

DRESS = {}
from concurrent.futures import ThreadPoolExecutor as _TP  # shapely works outside Python's lock: threads use the cores

NCORE = max(2, min(8, (os.cpu_count() or 4) // 2))
from par import many as _many
import frame as _FR0

height = _many(height, base=(src("frame.py", "heights.py", "par.py"), np.asarray(_FR0.tall_line(), float)))


# the finished ground is a drawing, ground_final.json.gz: every shape set out by hand and used exactly as drawn
_FG = V2 / "ground_final.json.gz"
import gzip as _gz

_J = json.loads(_gz.open(_FG).read())
_pg = lambda v: shapely.multipolygons([Polygon(q[0], q[1:]) for q in v]) if v else shapely.MultiPolygon()
_top = unary_union([road, pit, runoff, verge, paint, paint_y, *PITS.values(), *([kerb_poly] if hasattr(kerb_poly, "area") else kerb_poly)])
shapely.prepare(_top)
_ok = lambda q: q if q.is_valid else shapely.make_valid(q).buffer(0)


def _under(g):
    """the drawn surface without what lies on top of it (roads, kerbs, lines), on a 0.1 mm grid so no odd shape can stop it"""
    out = []
    for q in g.geoms:
        q = _ok(q)
        if _top.intersects(q):
            q = q.difference(_ok(clip_rect(_top, *q.bounds)), grid_size=1e-4)
        out += [p for p in shapely.get_parts(q) if p.geom_type == "Polygon" and p.area > 1e-4]
    out = (
        [p for p in shapely.get_parts(shapely.union_all(out, grid_size=1e-4)) if p.geom_type == "Polygon" and p.area > 1e-4] if out else []
    )
    return shapely.multipolygons(out) if out else shapely.MultiPolygon()


_jobs = [("ground", _J["ground"]), ("side_c", _J["side_c"]), ("side_a", _J["side_a"])] + [(k, v) for k, v in _J["DRESS"].items() if v]
with _TP(NCORE) as _ex:
    _tk = _top.wkb
    _res = list(
        _ex.map(lambda q: memo("under", (json.dumps(q[1]), _tk), lambda: _under(_pg(q[1]))), _jobs)
    )  # side by side: shapely works outside Python's lock
ground, side_c, side_a = _res[:3]
DRESS = {k: g for (k, _), g in zip(_jobs[3:], _res[3:])}
# no hole round a kerb or beside a road: a strip the drawing leaves free joins the ground it lies against
_near = unary_union([kerb_poly.buffer(2.5), _top.buffer(1.5)])
_S = {"ground": ground, "side_c": side_c, "side_a": side_a, **DRESS}
shapely.prepare(_near)
_C = {k: unary_union([p.intersection(_near) for p in shapely.get_parts(g) if _near.intersects(p)]) for k, g in _S.items()}
_gaps = [
    p
    for p in shapely.get_parts(
        _near.difference(unary_union([q.buffer(0.004) for q in _C.values()] + [clip_rect(_top, *_near.bounds).buffer(0.004)]))
    )
    if p.geom_type == "Polygon" and p.area > 0.03 and not p.buffer(-0.02).is_empty
]
_more = {}
for p in _gaps:
    q = p.buffer(0.05, join_style=2)
    k = max(_C, key=lambda k_: _C[k_].intersection(q).area)
    _more.setdefault(k, []).append(p.buffer(0.005, join_style=2))
    print(f"  hole beside a kerb or road at {p.centroid.x:.1f},{p.centroid.y:.1f}: {p.area:.2f} m2 -> {k}")
for k, q in _more.items():
    g = shapely.multipolygons(
        [p for p in shapely.get_parts(unary_union([_S[k], *[x.difference(_top) for x in q]])) if p.geom_type == "Polygon" and p.area > 1e-4]
    )
    if k == "ground":
        ground = g
    elif k == "side_c":
        side_c = g
    elif k == "side_a":
        side_a = g
    else:
        DRESS[k] = g
print("  the ground as drawn: " + ", ".join(f"{k} {g.area:.0f} m2" for k, g in DRESS.items()))
# T1's tall wall parts the ground by up to 6 m: nothing crosses its line, or a triangle leans from the low side to the high one and shows in front of it
_tw = _LS(__import__("frame").tall_line()).buffer(0.19, cap_style="flat")
import inner as INNER

_iw = INNER.wall_line()
_tw = unary_union(
    [_tw] + ([_iw.buffer(0.09, cap_style="flat")] if not _iw.is_empty else [])
)  # the retaining wall along the back straight parts it by a metre
import underpass as UPASS
import station as STAT

_tw = unary_union([_tw, UPASS.hole(), STAT.hole()])  # the two ramps of the road under the main straight


def _cut_parts(g, c):
    """g without c, polygon by polygon: only those c touches are worked on, and one odd shape cannot spoil the rest"""
    out = []
    for p in shapely.get_parts(g):
        if not p.is_valid:
            p = p.buffer(0)
        out += [q for q in shapely.get_parts(p.difference(c) if p.intersects(c) else p) if q.geom_type == "Polygon" and q.area > 1e-4]
    return shapely.multipolygons(out) if out else shapely.MultiPolygon()


side_c, side_a, ground = (_cut_parts(g, _tw) for g in (side_c, side_a, ground))
DRESS = {k: _cut_parts(g, _tw) for k, g in DRESS.items()}
# lawn lettering (ground.json "lettering"): the circuit's name painted on the T1 lawn, its own surface cut out of
# the grass (nothing coplanar); physically still grass
for _k, _g in GND.lettering(N).items():
    _g = mgeom(_g).intersection(ground).buffer(0)
    if not _g.is_empty:
        DRESS[_k] = unary_union([DRESS.get(_k, Polygon()), _g]).buffer(0)
        ground = ground.difference(_g).buffer(0)
paved_all = memo("paved", (network, kerb_poly, verge), lambda: unary_union([network, kerb_poly, verge]).buffer(0))
# the racing surfaces (2 m cells): the pit lane and its lines, and every paved surface within 45 m (the barrier distance:
# where a car can go) of ANY layout's lap (top resolution where it can be driven; one zone for the
# whole venue, so every layout's build has the same visual meshes and the venue split shares them). Further away: 4 m.
NEAR_GP_M = 45.0
_ngp = unary_union([road, mgeom(venue_laps())]).buffer(NEAR_GP_M)
race_all = memo(
    "race",
    (pit, list(PITS.values()), _ngp, road, runoff, verge, kerb_poly, paint, paint_y),
    lambda: unary_union(
        [pit, *PITS.values(), pit.buffer(1.0).intersection(unary_union([paint, paint_y]))]
        + [g.intersection(_ngp) for g in (road, runoff, verge, kerb_poly, paint, paint_y)]
    ).buffer(0),
)
for nm, g in (
    ("road", road),
    ("pit", unary_union([pit, *PITS.values()])),
    ("runoff", runoff),
    ("side concrete", side_c),
    ("side asphalt", side_a),
    ("grass", ground),
):
    print(f"  {nm:14s} {g.area:10.0f} m2")

# ---- meshing -----------------------------------------------------------------------------------------------------
# One shared grid for every surface:
# 20 m cells, split into 4 m cells within 15 m of anything paved; every cell edge split every 4 m, so neighbouring
# surfaces share exactly the same boundary points (no T-junctions, no cracks) and every vertex takes its height from
# the one smooth height field (no layer offsets: the surfaces never overlap, so nothing is coplanar).
# A third level: 4 m cells on or within 1 m of the paving split into 2 m cells,
# and every edge split every SEG = 1 m: curved edges round, the flat-triangle error over a crest ~2-3 mm,
# the physics surface (built from these triangles) follows the smooth heights closely. Grass away from roads unchanged.
FINE, COARSE, PAVED_CELL, SEG, CELL_SEG = 4.0, 20.0, 2.0, 1.0, 2.0
BESIDE = 18.0
# The 2 m cells only on and within
# 1 m of the RACING surfaces (GP, layouts, pit lane, verge, kerbs); service roads and side paving keep 4 m cells. Cell
# sides carry their extra points (every CELL_SEG) only where a neighbour is finer: 4 m cells on all sides (they meet 2 m
# cells), a 20 m cell only on a side it shares with a split 20 m cell. Open grass is then plain 20 m squares (2
# triangles), with no T-junction anywhere (GEOS keeps a cell's points
# through the clipping, so both sides of a shared edge have the same vertices).
FAR_PATCH = 84.0  # 4 m squares as far as this from the racing surfaces: the banks need points for their patches of fresh and dry grass


def _bankfoot():
    """the roads that run along a bank: {name: pts, side, drain}"""
    f = V2 / "bankfoot.json"
    return json.loads(f.read_text()) if f.exists() else {}


def _bend(cx, cy, size, n=4):
    """how far the ground leaves a flat-sided square cell (corner cx, cy), in metres: the worst of n x n steps against its corners' own surface"""
    t = np.arange(n + 1) / n
    U, V_ = (a.ravel() for a in np.meshgrid(t, t))
    P = np.stack([cx[:, None] + U * size, cy[:, None] + V_ * size], -1)
    H = height(P.reshape(-1, 2)).reshape(len(cx), -1)
    c = [H[:, k] for k in (0, n, (n + 1) * n, (n + 1) ** 2 - 1)]
    return np.abs(
        H - (c[0][:, None] * (1 - U) * (1 - V_) + c[1][:, None] * U * (1 - V_) + c[2][:, None] * (1 - U) * V_ + c[3][:, None] * U * V_)
    ).max(1)


def _cells():
    """squares of 20, 4, 2 and 1 m, split where the ground bends and on the racing surfaces, nowhere else: a bank's crest and foot are drawn as they are, flat land costs two
    triangles a square. A square's sides carry a point wherever any smaller square has a corner on them, so no T-junction anywhere."""
    gx0, gy0, gx1, gy1 = ground.bounds
    global GRID0
    xs = np.arange(np.floor(gx0 / COARSE) * COARSE, gx1, COARSE)
    ys = np.arange(np.floor(gy0 / COARSE) * COARSE, gy1, COARSE)
    x0, y0 = xs[0], ys[0]
    GRID0 = (float(x0 - 10 * COARSE), float(y0 - 10 * COARSE))  # the clip blocks' origin, on the cells' grid
    near = unary_union([paved_all.buffer(15.0), race_all.buffer(FAR_PATCH)])
    shapely.prepare(near)
    on = race_all.buffer(1.0)
    shapely.prepare(on)
    _beside = unary_union(
        [
            race_all.buffer(BESIDE),
            *[_LS(q["pts"]).buffer(17.0) for k_, q in _bankfoot().items() if k_ == "T5 to T8"],
            _LS([(416.0, 152.6), (72.0, 641.0)]).buffer(11.5, cap_style="flat"),
            shapely.Point(804.0, -376.0).buffer(50.0),
        ]
    )
    shapely.prepare(_beside)  # 2 m cells beside the lap: the ground's patches need points to sit on
    sq = lambda q, w_: shapely.box(x0 + q[:, 0], y0 + q[:, 1], x0 + q[:, 0] + w_, y0 + q[:, 1] + w_)

    def split(q, w_, k):
        d = np.arange(k) * (w_ // k)
        a, b = (v.ravel() for v in np.meshgrid(d, d))
        return np.stack([q[:, 0][:, None] + a, q[:, 1][:, None] + b], -1).reshape(-1, 2)

    X, Y = np.meshgrid(xs - x0, ys - y0)
    Q = np.c_[X.ravel(), Y.ravel()].round().astype(int)
    hit = shapely.intersects(near, sq(Q, 20))
    hit |= _bend(x0 + Q[:, 0], y0 + Q[:, 1], 20.0, 10) > 0.06
    L20 = Q[~hit]
    Q = split(Q[hit], 20, 5)
    race = shapely.intersects(on, sq(Q, 4))
    hit = race | (_bend(x0 + Q[:, 0], y0 + Q[:, 1], 4.0) > 0.025) | shapely.intersects(_beside, sq(Q, 4))
    L4 = Q[~hit]
    r2 = np.repeat(race[hit], 4)
    Q = split(Q[hit], 4, 2)
    hit = ~r2 & (_bend(x0 + Q[:, 0], y0 + Q[:, 1], 2.0, 2) > 0.03)
    L2 = Q[~hit]
    L1 = split(Q[hit], 2, 2)
    C_ = np.zeros((int(xs[-1] - x0) + 22, int(ys[-1] - y0) + 22), bool)
    out = []
    for q, w_ in ((L20, 20), (L4, 4), (L2, 2), (L1, 1)):
        for a, b in ((0, 0), (w_, 0), (w_, w_), (0, w_)):
            C_[q[:, 0] + a, q[:, 1] + b] = True
    for q, w_ in ((L20, 20), (L4, 4), (L2, 2), (L1, 1)):
        if not len(q):
            continue
        t = np.arange(w_)
        z = np.zeros(w_, int)
        r = np.r_[np.c_[t, z], np.c_[z + w_, t], np.c_[w_ - t, z + w_], np.c_[z, w_ - t], [[0, 0]]]
        P = q[:, None] + r[None]
        k = C_[P[..., 0], P[..., 1]]
        k[:, -1] = True
        idx = np.repeat(np.arange(len(q)), k.sum(1))
        out.append(shapely.polygons(shapely.linearrings(P[k] + np.array([x0, y0]), indices=idx)))
    print(f"  ground cells: {len(L20)} of 20 m, {len(L4)} of 4 m, {len(L2)} of 2 m, {len(L1)} of 1 m")
    return np.concatenate(out)


def _clip_cells(cells, geom, sizes=(200.0, COARSE)):
    """cells ∩ geom, clipped in stages (profile: one intersection of ~100 k cells with a whole surface took 15 of
    build3d's 17 minutes, the grass being one polygon with hundreds of holes): geom is first cut into 200 m and then
    20 m blocks on the cells' own grid (every cell lies inside one block, block edges are cell edges), and each cell
    is clipped against its block's small piece only. Same geometry, the cut points are where the cells would cut."""
    b = shapely.bounds(cells)
    cx, cy = (b[:, 0] + b[:, 2]) / 2, (b[:, 1] + b[:, 3]) / 2
    out = np.empty(len(cells), dtype=object)

    def rec(sel, g, lv):
        if g.is_empty:
            out[sel] = shapely.Polygon()
            return
        if lv == len(sizes):
            out[sel] = shapely.intersection(cells[sel], g)
            return
        sz = sizes[lv]
        kx = np.floor((cx[sel] - GRID0[0]) / sz).astype(int)
        ky = np.floor((cy[sel] - GRID0[1]) / sz).astype(int)
        keys = np.unique(np.c_[kx, ky], axis=0)
        blocks = shapely.box(
            GRID0[0] + keys[:, 0] * sz, GRID0[1] + keys[:, 1] * sz, GRID0[0] + (keys[:, 0] + 1) * sz, GRID0[1] + (keys[:, 1] + 1) * sz
        )
        pieces = shapely.intersection(blocks, g)
        jobs = [(sel[(kx == ax) & (ky == ay)], gp, lv + 1) for (ax, ay), gp in zip(keys, pieces)]
        if lv == 0:  # the 200 m blocks do not touch each other's cells: side by side
            with _TP(NCORE) as ex:
                list(ex.map(lambda j: rec(*j), jobs))
        else:
            for j in jobs:
                rec(*j)

    rec(np.arange(len(cells)), geom, 0)
    return out


_CKEY = None


def _cdt(geom):
    """the triangles (n, 3 points, 2) of geom cut by the shared cells"""
    tree = shapely.STRtree(CELLS)
    idx = tree.query(geom, predicate="intersects")
    if not len(idx):
        return None
    parts = _clip_cells(CELLS[idx], geom)
    parts = parts[~shapely.is_empty(parts)]
    # the cells carry their own side points (_cells); the surfaces' outlines were densified to SEG before (below),
    # identically on both sides of every shared edge
    with _TP(NCORE) as ex:
        tris = np.concatenate(
            list(
                ex.map(
                    lambda q: shapely.get_parts(shapely.get_parts(shapely.constrained_delaunay_triangles(q))),
                    np.array_split(parts, NCORE * 4),
                )
            )
        )
    tris = tris[shapely.get_type_id(tris) == 3]
    C3 = shapely.get_coordinates(shapely.get_exterior_ring(tris)).reshape(-1, 4, 2)[:, :3]
    return C3


def triangulate(geom, dz, uv_mode, cell=None, seg=None):
    """geom clipped by the shared cells, every edge split to <= FINE m, constrained Delaunay -> V (n,3 glTF), F, UV"""
    global _CKEY
    if _CKEY is None:
        _CKEY = key_of(shapely.get_coordinates(CELLS), shapely.get_num_coordinates(CELLS), np.array(GRID0))
    C3 = memo("tris", (geom, _CKEY), lambda: _cdt(geom))
    if C3 is None:
        return None
    e1, e2 = C3[:, 1] - C3[:, 0], C3[:, 2] - C3[:, 0]
    ok = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) > 1e-6
    C3 = C3[ok]
    if not len(C3):
        return None
    P = C3.reshape(-1, 2)
    key = np.round(P, 4)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    P = uniq.astype(float)
    h = height(P) + dz
    Fa = inv.reshape(-1, 3)
    Vg = np.c_[P[:, 0], h, -P[:, 1]]
    a, b, c = Vg[Fa[:, 0]], Vg[Fa[:, 1]], Vg[Fa[:, 2]]
    ny = np.cross(b - a, c - a)[:, 1]
    Fa[ny < 0] = Fa[ny < 0][:, [0, 2, 1]]
    if uv_mode == "road":
        d, i = cKDTree(GC).query(P)
        lat = ((P - GC[i]) * gr[i]).sum(1)  # + = right of the direction of travel
        u = np.clip((lat + wl[i]) / (wl[i] + wr[i]), 0, 1)
        v = gs[i] / 12.0
        UV = np.c_[u, v]
    else:
        UV = np.c_[P[:, 0], -P[:, 1]] / 5.0
    return Vg, Fa, UV


# ---- GLB writer (triangles, loose lines, nodes with rotation) ----------------------------------------------------
class W:
    def __init__(s):
        s.bin = bytearray()
        s.views, s.acc, s.meshes, s.nodes, s.mats = [], [], [], [], []

    def view(s, data, target=None):
        while len(s.bin) % 4:
            s.bin += b"\0"
        s.views.append({"buffer": 0, "byteOffset": len(s.bin), "byteLength": len(data), **({"target": target} if target else {})})
        s.bin += data
        return len(s.views) - 1

    def accessor(s, arr, kind, comp, target=None, mm=False):
        arr = np.ascontiguousarray(arr)
        v = s.view(arr.tobytes(), target)
        a = {"bufferView": v, "componentType": comp, "count": int(len(arr)), "type": kind}
        if mm:
            a["min"] = arr.min(0).tolist()
            a["max"] = arr.max(0).tolist()
        s.acc.append(a)
        return len(s.acc) - 1

    def material(s, name, rgb, rough=0.9, tex=None, normal=None, orm=None, metal=0.0, alpha=None, double=False, detail=None):
        pbr = {"baseColorFactor": [*rgb, 1.0], "metallicFactor": metal, "roughnessFactor": rough}
        if tex is not None:
            pbr["baseColorTexture"] = {"index": tex}
        m = {"name": name, "pbrMetallicRoughness": pbr}
        if orm is not None:
            pbr["metallicRoughnessTexture"] = {"index": orm}
            m["occlusionTexture"] = {"index": orm}
        if normal is not None:
            m["normalTexture"] = {"index": normal}
        if alpha == "BLEND":
            m["alphaMode"] = "BLEND"
            m["extras"] = {
                "alphaKind": "soft"
            }  # (said outright, or the game cuts the wires hard and a far fence becomes a cloud of dots)                     # (the barrier kit's chain-link: thin wires fade to a haze)
        elif alpha:
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = float(alpha)
        # nothing here is see-through, but the game's baked ground cover skips cut-out materials: a 4 m cell whose probe stood inside a wall
        # or under a board drew an orange stain on the ground and roofs round it. Not the fence cables: the game smooths those only as solid ones
        elif name.startswith(
            (
                "Bld_",
                "Kit_Wall",
                "Kit_board",
                "Kit_banner",
                "Kit_Belt",
                "Kit_Tyre",
                "Kit_TecPro",
                "Kit_Pit",
                "Kit_Gantry",
                "Kit_Panel",
                "Kit_Start",
                "Kit_Guardrail",
                "Kit_Fence_Post",
                "Kit_Galvanised",
                "Kit_Sealant",
            )
        ):
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.4
        if double:
            m["doubleSided"] = True
        if detail is not None:  # the game's world-tiled ground detail (src/lib/render/ground-detail.ts, as upstream's
            # converter writes it): the detail map in the black emissive slot, extras.groundDetail = {tileM, mean (linear)}
            m["emissiveTexture"] = {"index": detail[0]}
            m["emissiveFactor"] = [0.0, 0.0, 0.0]
            m["extras"] = {"groundDetail": {"tileM": detail[1], "mean": detail[2]}}
        s.mats.append(m)
        return len(s.mats) - 1

    def texture(s, png, repeat=False):
        # sampler 0 = repeat along u, clamp v (boards, banners, kerb strips: no bleed at the top / bottom edge);
        # sampler 1 = repeat both (ground tiles, chain-link): with sampler 0 the tiles smeared their edge row into stripes
        # one texture per distinct image: identical PNGs (e.g. a board and a banner of the same design) share it;
        # the venue split needs every image unique within a file
        if not hasattr(s, "imgs"):
            s.imgs, s.texs, s.tex_of = [], [], {}
        k = hash(png) if isinstance(png, (bytes, bytearray)) else None
        k = None if k is None else (k, repeat)
        if k is not None and k in s.tex_of and s.tex_of[k][1] == png:
            return s.tex_of[k][0]
        s.imgs.append({"bufferView": s.view(png), "mimeType": "image/png"})
        s.texs.append({"source": len(s.imgs) - 1, "sampler": 1 if repeat else 0})
        if k is not None:
            s.tex_of[k] = (len(s.texs) - 1, bytes(png))
        return len(s.texs) - 1

    def tri_mesh(s, name, V, F, UV, mat, extras=None, N=None, cast=None, COL=None):
        # normals from the smooth height field (sliver triangles from the per-cell triangulation would otherwise give
        # star-shaped shading): n ~ (-dh/dx, 1, -dh/dz) in glTF, with z = -north; objects (the barrier kit) pass their own N
        if N is not None:
            nrm = np.asarray(N, float)
        else:
            E = np.c_[V[:, 0], -V[:, 2]]
            e = 0.5
            H_ = height(np.concatenate([E, E + [e, 0], E - [e, 0], E + [0, e], E - [0, e]])).reshape(5, -1)
            h0_ = H_[0]

            def slope(q0, q1):  # a drop beside a point (T3's tall wall holds the ground up) is not its slope: there the flatter side counts
                f, b = (q0 - h0_) / e, (h0_ - q1) / e
                return np.where(np.abs(f - b) > 0.6, np.where(np.abs(f) < np.abs(b), f, b), (f + b) / 2)

            hx, hn = slope(H_[1], H_[2]), slope(H_[3], H_[4])
            nrm = np.c_[-hx, np.ones(len(V)), hn]
            nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
        # split into TILE m tiles: upstream's compression quantizes each mesh to 16 bits over ITS OWN bounding box,
        # so one site-wide mesh got a 1-3 cm grid (and a different one per surface: cracks, steps, wobbly lines, brown
        # slits). A 150 m tile gets a ~2 mm grid. Each tile keeps its surface's name as a prefix ("Road.t3_5": the
        # builder still reads it as Road) and in extras.name (the game's noShadowMeshes matches that tag).
        TILE = (
            300.0
            if name.startswith("Barrier_") or (mat is not None and s.mats[mat].get("name", "").startswith("Lake_Water"))
            else 150.0
            if name != "Prop_StartLights_0"
            else 1e6
        )  # walls and fences: 5 mm steps are plenty, half the meshes
        if extras is not None:  # a hidden physics mesh: one node, kept bit-exact by the compressor (never quantized)
            pr = {
                "attributes": {
                    "POSITION": s.accessor(V.astype(np.float32), "VEC3", 5126, 34962, True),
                    "NORMAL": s.accessor(nrm.astype(np.float32), "VEC3", 5126, 34962),
                    "TEXCOORD_0": s.accessor(UV.astype(np.float32), "VEC2", 5126, 34962),
                },
                "indices": s.accessor(F.reshape(-1).astype(np.uint32), "SCALAR", 5125, 34963),
                "mode": 4,
            }
            s.meshes.append({"name": name, "primitives": [pr]})
            s.nodes.append({"name": name, "mesh": len(s.meshes) - 1, "extras": extras})
            return
        # (J1: dotted lines of sky across the road along tile edges: each tile is quantized on its own, so
        # the vertices of a seam rounded differently in the two tiles) a triangle touching a tile goes into it: the seam
        # triangles are in both tiles (same surface, same depth: no flicker) and cover each other's pin-holes
        vk = np.floor(np.c_[V[:, 0], -V[:, 2]] / TILE + (0.5 if TILE > 1e5 else 0.0)).astype(int)
        tk = vk[F]  # (nF, 3, 2)
        # only the small ones, near the track: a big triangle drawn twice, 2 mm apart after rounding, flickers and costs size
        Q_ = V[F]
        big_ = np.max(np.linalg.norm(Q_ - np.roll(Q_, 1, axis=1), axis=2), axis=1) > 12.0
        tk[big_] = tk[big_][:, :1]
        if s.mats[mat].get("alphaMode") == "BLEND":
            tk[:] = tk[
                :, :1
            ]  # a see-through piece goes into one tile only: drawn twice it is a darker patch with hard edges (fence mesh, tyre marks)
        for kx, ky in sorted(set(map(tuple, tk.reshape(-1, 2)))):
            sel = ((tk[..., 0] == kx) & (tk[..., 1] == ky)).any(1)
            Ft = F[sel]
            used, inv = np.unique(Ft.reshape(-1), return_inverse=True)
            pr = {
                "attributes": {
                    "POSITION": s.accessor(V[used].astype(np.float32), "VEC3", 5126, 34962, True),
                    "NORMAL": s.accessor(nrm[used].astype(np.float32), "VEC3", 5126, 34962),
                    "TEXCOORD_0": s.accessor(
                        (UV[used] if mat not in MAT_TILE else np.round((UV[used] - np.floor(UV[used].min(0))) * 1024) / 1024).astype(
                            np.float32
                        ),
                        "VEC2",
                        5126,
                        34962,
                    ),
                },  # ground: whole tiles taken off, 6 mm steps: packs to half
                "indices": s.accessor(inv.astype(np.uint32), "SCALAR", 5125, 34963),
                "material": mat,
                "mode": 4,
            }
            if COL is not None:
                pr["attributes"]["COLOR_0"] = s.accessor(
                    np.asarray(COL)[used].astype(np.float32), f"VEC{np.asarray(COL).shape[1]}", 5126, 34962
                )
            tn = name if name == "Prop_StartLights_0" else f"{name}.t{kx}_{ky}"  # the game finds the start lamps' panel by this exact name
            s.meshes.append({"name": tn, "primitives": [pr]})
            s.nodes.append(
                {"name": tn, "mesh": len(s.meshes) - 1, "extras": {"name": name, **({"castShadow": cast} if cast is not None else {})}}
            )

    def line_mesh(s, name, P, closed):
        idx = np.arange(len(P))
        E = np.c_[idx[:-1], idx[1:]]
        if closed:
            E = np.r_[E, [[len(P) - 1, 0]]]
        pr = {
            "attributes": {"POSITION": s.accessor(P.astype(np.float32), "VEC3", 5126, 34962, True)},
            "indices": s.accessor(E.reshape(-1).astype(np.uint32), "SCALAR", 5125, 34963),
            "mode": 1,
        }
        s.meshes.append({"name": name, "primitives": [pr]})
        s.nodes.append({"name": name, "mesh": len(s.meshes) - 1})

    def empty(s, name, pos, quat):
        s.nodes.append({"name": name, "translation": [float(x) for x in pos], "rotation": [float(x) for x in quat]})

    def write(s, path):
        while len(s.bin) % 4:
            s.bin += b"\0"
        j = {
            "asset": {"version": "2.0", "generator": "scripts/shanghai/v2/build3d.py"},
            **({"extensionsUsed": ["KHR_materials_specular"]} if any("extensions" in q for q in s.mats) else {}),
            "scene": 0,
            "scenes": [{"nodes": list(range(len(s.nodes)))}],
            "nodes": s.nodes,
            "meshes": s.meshes,
            "materials": s.mats,
            "accessors": s.acc,
            "bufferViews": s.views,
            "buffers": [{"byteLength": len(s.bin)}],
        }
        if getattr(s, "imgs", None):
            j.update(
                images=s.imgs,
                textures=s.texs,
                samplers=[
                    {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 33071},
                    {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497},
                ],
            )
        js = json.dumps(j, separators=(",", ":")).encode()
        js += b" " * ((4 - len(js) % 4) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(s.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A))
            f.write(js)
            f.write(struct.pack("<II", len(s.bin), 0x004E4942))
            f.write(bytes(s.bin))


w = W()
# (block 1) ground from Poly Haven CC0 scans (v2/ground_tex.py: one tile per surface, ~2 mm a texel), large-scale
# variation per vertex (COLOR_0, GROUND_VAR below). The track keeps the name "Asphalt" (track data roadMaterials: the
# game's asphalt shader adds rubber line and aggregate bump over its colour map).
GT = json.loads((V2 / "parts/ground/ground_tiles.json").read_text())


def _tile_png(name):
    """a ground tile, kept at the size the file can carry (under 30 MB): the road 1792 px, the rest 4-8 mm a pixel (ground_tex.py makes them)"""
    b_ = io.BytesIO()
    f_ = V2 / f"parts/ground/{name}.webp"
    up = LIFT.get(name[7:-6], 1.0) if name.endswith("_color") else 1.0

    def go():
        im = Image.open(f_)
        if up != 1.0:
            t = np.arange(256) / 255.0
            l = np.where(t <= 0.04045, t / 12.92, ((t + 0.055) / 1.055) ** 2.4) * up
            o = np.where(l <= 0.0031308, l * 12.92, 1.055 * np.maximum(l, 1e-9) ** (1 / 2.4) - 0.055)
            im = im.convert("RGB").point([int(round(v)) for v in np.clip(o * 255, 0, 255)] * 3)
        if name in TILE_PX:
            im = im.resize((TILE_PX[name],) * 2, Image.LANCZOS)
        im.save(b_, "PNG", compress_level=3)
        return b_.getvalue()

    return memo("tile", (f_, up, TILE_PX.get(name)), go)


TILE_PX = {"ground_runoff_color": 1408, "ground_gravel_color": 1088}  # a touch smaller than they are stored, for the 30 MB
LIFT = {
    "runoff": 1.35,
    "concrete": 1.50,
    "gravel": 1.55,
    "lawn": 3.0,
    "slab": 1.25,
    "grass": 1.25,
}  # these tiles are stored brighter (linear), so a surface can be paler than the plain tile: a tint is still written against the plain tile and may go up to the lift


def _gtex(k, maps=("color", "normal", "orm")):
    return {m: w.texture(_tile_png(f"ground_{k}_{m}"), repeat=True) for m in maps}


MAT_TILE = {}  # material index -> (tile m, variation kind)
ROOM = {k: 0.80 for k in ("runoff", "blue", "concrete", "dusty", "gravel", "lawn", "yard", "runway", "slab", "paving")} | {
    "lawn": 0.72,
    "concrete": 0.646,
}  # the vertex colour of a plain spot: a patch may be up to 1 / 0.8 brighter (weather.py)


def _gmat(name, k, rough=1.0, maps=("color", "normal", "orm"), tint=(1.0, 1.0, 1.0), plain=False, kind=None):
    if k in ("track", "pit", "runoff"):
        tint = tuple(c * f for c, f in zip(tint, (1.0, 0.97, 0.88)))
    tint = tuple(
        min(1.0, c / LIFT.get(k, 1.0) / (1.0 if plain else ROOM.get(kind or k, 1.0))) for c in tint
    )  # (plain: drawn without vertex colours) measured over T1-T6 beside the pole lap: the real asphalt is neutral grey, ours read blue
    t = _gtex(k, maps)
    i = w.material(name, tint, rough, tex=t["color"], normal=t.get("normal"), orm=t.get("orm"))
    MAT_TILE[i] = (GT[k], kind or k)
    return i


# the grass as AC / upstream's converted circuits paint it: one unique colour texture over the whole
# site (GRASS_MACRO, ~0.7 m a texel, written below once the grass's extent is known: never repeats) times the game's
# world-tiled detail (ground-detail.ts: the 2 mm scan tile, stochastically tiled at two scales, faded out past 30-160 m,
# matte specular, plus its scanned grass normals). No own normal / ORM maps: they would repeat on the 4 m grid.
GRASS_BASE = 0.528  # room above the plain green for straw, which is paler (ground_var brings the rest down to it)
C24 = (
    0.97,
    0.91,
    0.805,
)  # the 2024 walk, measured beside ours on the same spots: the service concrete a touch paler and warmer; its light top as the helicopter saw it; a little greyer, then as dark and as yellow as beside T8 from the air (178/169/153) and dirtier, nine shots from exactly the same cameras
START_GREY = (0.66, 0.655, 0.635)  # the poured road between the main straight's left wall and its stand (2024 qualifying, helicopter)
PLAIN = {
    "concrete": _gmat("Concrete_Plain", "concrete", tint=C24, plain=True),
    "asphalt": _gmat("Asphalt_Plain", "runoff", tint=(0.78, 0.78, 0.79), plain=True),
}  # for pieces that bring their own shade
M = {
    "asphalt": _gmat(
        "Asphalt", "track", tint=(0.70, 0.695, 0.775)
    ),  # as dark beside the paint and the gravel as in five 2024 helicopter and film shots
    "pit_concrete": _gmat("Concrete_Pit", "concrete", tint=(0.70, 0.725, 0.755)),
    "runoff": _gmat("Asphalt_Runoff", "runoff", tint=(0.78, 0.78, 0.79)),
    "concrete": _gmat("Concrete_Service", "concrete", tint=C24),
    "side_asphalt": _gmat("Asphalt_Service", "runoff", tint=(0.80, 0.80, 0.81)),
    "grass": _gmat(
        "Grass_Dry", "grass", tint=(0.592 / GRASS_BASE, 0.650 / GRASS_BASE, 0.325 / GRASS_BASE)
    ),  # the fresh green of April 2024, measured on three helicopter shots against the track beside it
    "paint": w.material("Line_Paint", tuple(MKG.SPEC["white"]), 0.75),
    "paint_y": w.material("Line_Paint_Yellow", tuple(MKG.SPEC["yellow"]), 0.75),
}  # (0.55 glared into a low sun; beaded road paint reads matte)
# ground dressing (flat colours until the materials stage): linear albedo read off the 2026 race-weekend footage
# (overcast TV frames, scaled to the asphalt there): dry race-week grass (tan-brown, a little green), light tan
# gravel, run-off paint in the board colours of the spot
DRESS_MAT = {
    "yard": ("Concrete_Yard", None, 0.9),
    "runway": ("Concrete_Runway", None, 0.9),
    "runway_wet": ("Concrete_Runway_Wet", None, 0.6),
    "plaza": ("Stone_Plaza", None, 0.9),
    "plaza_dark": ("Stone_Plaza_Dark", None, 0.9),
    "ballast": ("Rail_Ballast", None, 1.0),
    "runoff_warm": ("Asphalt_Outfield_Warm", None, 0.9),
    "runoff_fresh": ("Asphalt_Outfield_Fresh", None, 0.9),
    "paving_green": ("Concrete_Grid_Green", None, 0.9),
    "turf": ("Turf_Carpet", (0.050, 0.195, 0.022), 0.95),
    "turf_deep": ("Turf_Cloth_Dark", (0.013, 0.050, 0.016), 0.95),
    "turf_mat": ("Turf_Mat", (0.086, 0.232, 0.058), 0.95),
    "turf_pale": ("Turf_Mat_Pale", (0.150, 0.330, 0.095), 0.95),
    "drain": ("Slot_Drain", (0.035, 0.036, 0.038), 0.8),
    "rut": ("Worn_Gutter", None, 0.95),
    "drain_old": ("Slot_Drain_Old", (0.062, 0.058, 0.040), 0.95),
    "lip_old": ("Concrete_Lip_Old", (0.150, 0.138, 0.104), 0.95),
    "runoff_new": ("Asphalt_Outfield_New", None, 0.9),
    "runoff_grey": ("Asphalt_Outfield_Grey", None, 0.9),
    "service": ("Concrete_Straight_Grey", None, 0.9),
    "runoff_dusty": ("Asphalt_Outfield_Dusty", None, 0.9),
    "runoff_ash": ("Asphalt_Outfield_Ash", None, 0.9),
    "road_grey": ("Asphalt_Ring_Road", None, 0.9),
    "gravel_worn": ("Gravel_Worn", None, 1.0),
    "bank_net": ("Bank_Netting", None, 0.95),
    "lip_pale": ("Concrete_Lip_Pale", None, 0.9),
    "paving_white": ("Concrete_Border_White", None, 0.9),
    "paving_grid": ("Concrete_Border_Grid", None, 0.9),
    "paving_olive": ("Concrete_Border_Olive", None, 0.9),
    "runoff_blue": ("Asphalt_Outfield_Blue", None, 0.9),
    "paving_blue": ("Concrete_Grid_Blue", None, 0.9),
    "gravel_track": ("Gravel_Track", None, 1.0),
    "soil": ("Ground_Soil", None, 1.0),
    "earth": ("Ground_Earth", None, 1.0),
    "lip": ("Concrete_Lip", None, 0.9),
    "gravel": ("Gravel_Trap", (0.40, 0.33, 0.22), 1.0),
    "runoff_asphalt": ("Asphalt_Outfield", (0.10, 0.10, 0.105), 0.9),
    "concrete": ("Concrete_Outfield", (0.42, 0.41, 0.38), 0.9),
    "runoff_dark": ("Asphalt_Outfield_Dark", None, 0.9),
    "runoff_worn": ("Asphalt_Outfield_Worn", None, 0.9),
    "paving": ("Concrete_Grid", None, 0.9),
    "tyrewall_base": ("Tyrewall_Base", (0.16, 0.18, 0.22), 0.9),
    "paint_green": ("Paint_Runoff_Green", None, 0.6),
    "paint_blue": ("Paint_Runoff_Blue", None, 0.6),
    "paint_red": ("Paint_Runoff_Red", None, 0.6),
    "paint_lawn": ("Paint_Lawn_White", None, 0.8),
    "lawn": ("Grass_Lawn", None, 1.0),
    "water": ("Lake_Water", (0.075, 0.072, 0.042), 0.16),
}  # (the name gets the game's water shader)
import brand_kit as BK  # run-off paint = the brand palette's colours


def _lin(hx):
    c = np.array([int(hx[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    return tuple(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4))


ON_GROUND = {
    **BK.PAINT,
    "green": "#4DA860",
    "red": "#D0342A",
    "purple": "#563A52",
    "yellow": "#F0EA08",
    "blue": "#1C5CA8",
    "royal": "#273C6B",
}  # worn run-off paint as in the 2024 helicopter shots, duller than the boards
for _k in BK.PAINT:
    DRESS_MAT["paint_" + _k] = (f"Paint_Runoff_{_k.title()}", _lin(ON_GROUND[_k]), 0.6)
DRESS_MAT["paving_deep"] = (
    "Concrete_Grid_Deep",
    None,
    0.9,
)  # the open grid pavers behind the kerbs' tips at T14 and T16, painted deep green (walk 908, 980 s)
DRESS_MAT["paint_fresh"] = (
    "Paint_Runoff_Fresh",
    _lin("#2D9B47"),
    0.6,
)  # the race weekend's own green, laid down new: T6 exit, T12, T14 (walk 268-276, 612, 908-912 s)
DRESS_MAT["paint_lawn"] = ("Paint_Lawn_White", _lin("#E9EAE4"), 0.8)  # white line paint on grass, a touch duller than the boards
_PT = _gtex("paint")


def _dress_mat(k, nm, rgb, ro):  # textured ground dressing
    if k == "runoff_warm":
        return _gmat(nm, "runoff", tint=(0.79, 0.71, 0.68))  # T1's old, sun-bleached run-off asphalt
    if k == "runoff_grey":
        return _gmat(
            nm, "runoff", tint=(0.86, 0.785, 0.76)
        )  # older run-off between the two: inside T8, the old runway's dark half (2024 helicopter shots)
    if k == "service":
        return _gmat(
            nm, "concrete", tint=START_GREY
        )  # the poured road between the main straight's left wall and its stand: a plain mid grey (2024 qualifying, helicopter)
    if k == "runoff_ash":
        return _gmat(
            nm, "concrete", tint=(0.645, 0.584, 0.598), kind="runoff"
        )  # the old asphalt band through the gravel at T12: a cool grey (sprint lap 1 from the air)
    if k == "road_grey":
        return _gmat(
            nm, "concrete", tint=(0.715, 0.655, 0.66), kind="runoff"
        )  # the ring road round the site and the lots on it: pale, sun-bleached, one smooth surface (sprint lap 1 from the air)
    if k == "bank_net":
        return _gmat(nm, "concrete", rough=0.95, tint=(0.080, 0.080, 0.056))  # the canal bank under its dark netting
    if k == "runoff_dusty":
        return _gmat(nm, "concrete", tint=(0.78, 0.617, 0.55), kind="dusty")  # asphalt white with gravel dust behind T10's painted boards
    if k == "runoff_fresh":
        return _gmat(nm, "runoff", tint=(0.155, 0.158, 0.235))  # and the newer dark strip beside the line there
    if k == "paving_green":
        return _gmat(nm, "mint", tint=(1.0, 0.715, 0.715))  # the pale mint painted blocks of the border strip
    if k == "paving_deep":
        return _gmat(nm, "paving", tint=(0.085, 0.40, 0.215))
    if k == "yard":
        return _gmat(
            nm, "yard", tint=(0.77, 0.75, 0.71), maps=("color", "normal")
        )  # the paddock's poured concrete: 5 m slabs square to the pit building
    if k == "runway":
        return _gmat(
            nm, "runway", tint=(0.665, 0.594, 0.450), maps=("color", "normal")
        )  # the old runway inside the back straight: weathered slabs, four across, square to it
    if k == "runway_wet":
        return _gmat(nm, "runway", rough=0.62, tint=(0.150, 0.130, 0.105), maps=("color", "normal"))  # where rain stands on it
    if k == "plaza":
        return _gmat(nm, "slab", rough=0.86, tint=(0.76, 0.72, 0.73), maps=("color", "normal"))  # the stone slabs behind the stands
    if k == "plaza_dark":
        return _gmat(nm, "slab", rough=0.86, tint=(0.34, 0.295, 0.30), maps=("color", "normal"))  # the bands of dark stone across them
    if k == "ballast":
        return _gmat(nm, "gravel", tint=(0.50, 0.485, 0.52))  # the metro depot's track bed
    if k.startswith("turf"):
        return w.material(nm, rgb, ro, normal=_gtex("lawn", ("normal",))["normal"])
    if k == "runoff_blue":
        return _gmat(
            nm, "runoff", tint=(0.32, 0.315, 0.355), kind="blue"
        )  # the newer piece of T14's run-off beside the blue field, smooth and a little bluish
    if k == "runoff_new":
        return _gmat(nm, "runoff", tint=(0.262, 0.255, 0.312))  # T14's big old run-off, the darkest of the lap (crane camera 2024)
    if k == "lip_pale":
        return _gmat(nm, "concrete", tint=(0.87, 0.89, 0.83))  # and its clean pale concrete lip
    if k == "paving_white":
        return _gmat(nm, "mint", tint=(0.745, 0.69, 0.665))  # the bleached mint blocks of the border strips outside T8 and T11
    if k == "paving_grid":
        return _gmat(
            nm, "mint", tint=(0.51, 0.37, 0.29)
        )  # the same blocks with no paint on them, grown with moss: beside the mint ones at T8 (walk 430-450 s, sprint from the air)
    if k == "paving_olive":
        return _gmat(
            nm, "concrete", tint=(0.62, 0.655, 0.575)
        )  # and the greenish grey ones before and after them, and beside T10's exit (2024 helicopter shots)
    if k == "paving_blue":
        return _gmat(nm, "paving", tint=(0.54, 0.60, 0.73))
    if k == "rut":
        return _gmat(nm, "gravel", tint=(0.24, 0.185, 0.20))  # the silted gutter behind T1's first kerb: brown earth (walk 44-52 s)
    if k == "gravel_track":
        return _gmat(
            nm, "concrete", rough=1.0, tint=(0.985, 0.925, 0.83)
        )  # fine pale grit pressed by the marshals' cars, a shade lighter and greyer than the gravel (2024 helicopter shot over T1)
    if k == "gravel_worn":
        return _gmat(
            nm, "gravel", tint=(0.86, 0.765, 0.80)
        )  # where cars have driven through it: a touch darker and greyer, no edge to be seen (sprint 2024 from the air, T1)
    if "gravel" in k or "Gravel" in nm:
        return _gmat(nm, "gravel", tint=(1.05, 0.865, 0.905))
    if k == "runoff_asphalt":
        return _gmat(nm, "runoff", tint=(0.86, 0.85, 0.87))
    if k == "earth":
        return _gmat(
            nm, "gravel", tint=(0.213, 0.183, 0.162)
        )  # the bare brown earth between the tyre rows and the path at T10 and T11 (sprint 2024 from the air)
    if k == "soil":
        return _gmat(
            nm, "gravel", tint=(0.56, 0.50, 0.45)
        )  # bare trodden earth, darker and duller than the gravel (pf_066, pg_006, pd_036)
    if k == "runoff_worn":
        return _gmat(nm, "concrete", tint=(0.41, 0.355, 0.29))  # the service roads' brown, dusty asphalt (ph_042, pf_014, pg_081)
    if k == "concrete":
        return _gmat(nm, "concrete", tint=C24)
    if k == "lip":
        return _gmat(nm, "concrete", tint=(0.60, 0.62, 0.55))  # the thin kerb lips read as a dull beige (pe_057-060, pg_051)
    if k == "paving":
        return _gmat(nm, k, tint=(0.78, 0.78, 0.74))  # (measured over the lap: a touch too pale)
    if k == "runoff_dark":
        return _gmat(nm, "runoff", tint=(0.57, 0.57, 0.605))  # the fresh dark run-off (T1 outside)
    if k == "lawn":  # the mown green verges: a plain green under the game's own grass detail, no pictures of its own
        return _gmat(
            nm, "lawn", tint=(2.16, 1.52, 1.62)
        )  # the bright mown lawns of April 2024 (ground_var tells T1's, a little yellower, from the straight's deep green)
    if k.startswith("paint_"):  # paint over the asphalt's grain (ground_paint tile)
        i = w.material(
            nm,
            tuple(min(1.0, c / 0.84) for c in rgb),
            1.0,
            tex=_PT["color"],
            normal=_PT["normal"],
            **({} if k == "paint_ink" else {"orm": _PT["orm"]}),
        )
        if k == "paint_ink":
            w.mats[i]["extensions"] = {"KHR_materials_specular": {"specularFactor": 0.2}}  # the sky's sheen alone made it grey
        MAT_TILE[i] = (GT["paint"], "paint")
        return i
    return w.material(nm, rgb, ro)


for _k, (_nm, _rgb, _ro) in DRESS_MAT.items():
    M["dress_" + _k] = _dress_mat(_k, _nm, _rgb, _ro)
CELLS = _cells()
print(f"  shared grid: {len(CELLS)} cells")
TRI = {}
# the drawn road surfaces are NOT named Road*: upstream's builder measures the lap's width (and builds its road
# collider) from every mesh named Road*, so the layouts' roads and the verge made the lap look up to 13 m wider at every
# junction (West Long: its default racing line crossed grass at the rejoin). Its road is now only the hidden physics
# copy of THIS lap's track surface, "Road_Track" (physics_post.py names it Track_Surface_Road).
VIS_NAME = {
    "Road": "Asphalt_GP",
    "Road_Layouts": "Asphalt_Layouts",
    "Road_Verge": "Asphalt_Verge",
    "Road_Lines": "Paint_Lines",
    "Road_Lines_Yellow": "Paint_Lines_Yellow",
}
# ---- ground that differs between the layouts (v2/layout_local.py): each region (plus every layout-only kerb's
# footprint) is cut out of every shared surface, the same cut in every layout's build, so the shared meshes stay identical
# (venue split); the pieces become this layout's own meshes (*_L): the GP gets the region's design (the T3 exit: the closed
# intermediate link gravelled over, the kerb across it, its green tail), every other layout what was there.
import layout_local as LLOC

LOCAL = {}  # TRI name -> geometry (metres), this layout's own
_LREG = [(rid, mgeom(g), r) for rid, g, r in LLOC.regions(N)]
if _LREG:
    MLOC = unary_union([g for _, g, _ in _LREG] + [f.buffer(0.05) for f in KLOC_FOOT]).difference(polys["GP"]).buffer(0)

    def _cut(g, nm):
        loc = g.intersection(MLOC).buffer(0)
        if not loc.is_empty and loc.area > 1e-4:
            LOCAL[nm] = unary_union([LOCAL[nm], loc]).buffer(0) if nm in LOCAL else loc
        return g.difference(MLOC).buffer(0)

    road, pit, runoff, verge = _cut(road, "Road"), _cut(pit, "PitLane"), _cut(runoff, "Road_Layouts"), _cut(verge, "Road_Verge")
    paint, paint_y, side_c, side_a = (
        _cut(paint, "Road_Lines"),
        _cut(paint_y, "Road_Lines_Yellow"),
        _cut(side_c, "Runoff_Side_Concrete"),
        _cut(side_a, "Runoff_Side_Asphalt"),
    )
    ground = _cut(ground, "Grass_Placeholder")
    for _k in list(DRESS):
        DRESS[_k] = _cut(DRESS[_k], DRESS_MAT[_k][0])
    if LY is None:  # the GP's own design in each region
        for rid, g, r in _LREG:
            if "gp" not in r:
                continue
            Z = g.difference(polys["GP"]).difference(kerb_poly).buffer(0)
            D = LLOC.gp_design(N, r)
            pnt = {k: mgeom(v).intersection(Z).buffer(0) for k, v in D["paint"].items()}
            used = unary_union(list(pnt.values()) or [Polygon()])
            # 'keep': surfaces the GP keeps in the region (the link's asphalt + white lines up to the kerb's back)
            for nm in list(LOCAL):
                if nm in D["keep"]:
                    LOCAL[nm] = LOCAL[nm].difference(used).buffer(0)
                    used = unary_union([used, LOCAL[nm].intersection(Z)]).buffer(0)
                else:
                    LOCAL[nm] = LOCAL[nm].difference(Z).buffer(0)
            if D["thin"]:
                nm, rgb, tg = D["thin"]
                th = mgeom(tg).intersection(Z).difference(used).buffer(0)
                if not th.is_empty:
                    LOCAL[nm] = th
                    used = unary_union([used, th])
                    DRESS_MAT.setdefault("_thin", (nm, rgb, 1.0))
            for k, v in pnt.items():
                if not v.is_empty:
                    LOCAL[DRESS_MAT[k][0]] = unary_union([LOCAL.get(DRESS_MAT[k][0], Polygon()), v]).buffer(0)
            fill = DRESS_MAT[D["fill"]][0]
            LOCAL[fill] = unary_union([LOCAL.get(fill, Polygon()), Z.difference(used)]).buffer(0)
    LOCAL = {k: v for k, v in LOCAL.items() if not v.is_empty and v.area > 1e-4}
    print("  layout-local ground: " + ", ".join(f"{k} {v.area:.0f} m2" for k, v in LOCAL.items()))


# every surface's own outline densified to SEG (1 m) once, here: a shared edge between two surfaces is the same segments in
# both (they come from the same boolean operations), so equal subdivision gives both the same vertices (no cracks)
def _dens(g):
    """1 m steps along every outline near the racing surfaces and wherever the ground bends, 10 m on flat land far from them; an edge's two sides get the same points"""

    def ring(P):
        a, b = P[:-1], P[1:]
        L_ = np.linalg.norm(b - a, axis=1)
        m = (a + b) / 2
        n = np.maximum(1, np.ceil(L_ / SEG - 1e-9)).astype(int)
        far = (n > 1) & ~shapely.contains_xy(_NEARR, m[:, 0], m[:, 1])
        if far.any():
            i = np.flatnonzero(far)
            h = height(np.concatenate([a[i], m[i], b[i], a[i] * 0.75 + b[i] * 0.25, a[i] * 0.25 + b[i] * 0.75])).reshape(5, -1)
            flat = (
                np.maximum.reduce(
                    [
                        np.abs(h[1] - (h[0] + h[2]) / 2),
                        np.abs(h[3] - (h[0] * 0.75 + h[2] * 0.25)),
                        np.abs(h[4] - (h[0] * 0.25 + h[2] * 0.75)),
                    ]
                )
                < 0.02
            )
            i = i[flat]
            n[i] = np.maximum(1, np.ceil(L_[i] / 10.0 - 1e-9)).astype(int)
        k = np.repeat(np.arange(len(a)), n)
        j = np.arange(len(k)) - np.repeat(np.r_[0, np.cumsum(n)[:-1]], n)
        f = (j / n[k])[:, None]
        return np.r_[a[k] * (1 - f) + b[k] * f, P[-1:]]

    out = []
    for p in shapely.get_parts(g):
        if p.geom_type != "Polygon" or p.is_empty:
            continue
        q = shapely.Polygon(ring(shapely.get_coordinates(p.exterior)), [ring(shapely.get_coordinates(r)) for r in p.interiors])
        q = q if q.is_valid else shapely.make_valid(q, method="structure", keep_collapsed=False)
        out += [t for t in shapely.get_parts(q) if t.geom_type == "Polygon" and t.area > 1e-6]
    return shapely.multipolygons(out) if out else shapely.MultiPolygon()


_NEARR = race_all.buffer(12.0)
shapely.prepare(_NEARR)
road, pit, runoff, side_c, side_a, verge, paint, paint_y, ground = (
    _dens(g) for g in (road, pit, runoff, side_c, side_a, verge, paint, paint_y, ground)
)
DRESS = {k: _dens(g) for k, g in DRESS.items()}
PITS = {k: shapely.segmentize(g, SEG) for k, g in PITS.items() if not g.is_empty}
# the layout roads (West Long, inner links, T10 inner, moto, intermediate, T11-T13,
# pit entry link, slips) are written as Road_Layouts: the builder reads "Road..." as ROAD (full grip); as Runoff_Connectors
# they drove as run-off
WATER_DZ = -0.75  # the lakes and streams lie below the ground, between stone walls
_MATS = {}
_MODE = {}
# T11's old link road: new dark asphalt up to the runway, the runway's own surface across it, old grey asphalt beyond (2024 helicopter shots)
_ax, _ay, _an = np.array([257.0, 378.6]), np.array([6.0, 733.0]), np.array([-0.8170, -0.5766])
_al = _ay - _ax
OLD_RWY = Polygon([_ax + _an * 10.5, _ay + _an * 10.5, _ay - _an * 10.5, _ax - _an * 10.5])
OLD_LINK = Polygon([_ax + _an * 10.5, _ax + _an * 10.5 + _al * 0.45, _ax - _an * 75.0 + _al * 0.45, _ax - _an * 75.0])

for name, g, dz, mode, mat in (
    ("Road", road, DZ["road"], "road", M["asphalt"]),
    ("PitLane", pit, DZ["pit"], "plan", M["asphalt"]),
    *(
        (PIT_NAMES[k], g, DZ["pit"], "plan", M["pit_concrete"] if k == "concrete" else M.get("dress_" + k) or _dress_mat(k, *DRESS_MAT[k]))
        for k, g in PITS.items()
    ),
    ("Road_Layouts", runoff, DZ["runoff"], "plan", M["asphalt"]),
    ("Road_Verge", verge, DZ["road"], "plan", M["asphalt"]),
    ("Road_Lines", paint, 0.0, "plan", M["paint"]),
    ("Road_Lines_Yellow", paint_y, 0.0, "plan", M["paint_y"]),
    ("Runoff_Side_Concrete", side_c, DZ["side"], "plan", M["concrete"]),
    ("Runoff_Side_Asphalt", side_a, DZ["side"], "plan", M["side_asphalt"]),
    ("Grass_Placeholder", ground, DZ["grass"], "plan", M["grass"]),
) + tuple((DRESS_MAT[k][0], g, WATER_DZ if k == "water" else DZ["side"], "plan", M["dress_" + k]) for k, g in DRESS.items()):
    _MODE[name] = (dz, mode, mat)
    r = triangulate(g, dz, mode)
    if name == "Road_Layouts" and not (
        g.intersection(OLD_LINK).is_empty and g.intersection(RWY_10).is_empty
    ):  # cut along the old runway's edges, so that each part can have its own surface (see below); one road for the physics
        _q = [
            triangulate(h_, dz, mode)
            for h_ in (
                g.difference(OLD_LINK).difference(RWY_10),
                g.intersection(OLD_RWY),
                g.intersection(OLD_LINK).difference(OLD_RWY),
                g.intersection(RWY_10),
            )
            if not h_.is_empty
        ]
        _q = [q for q in _q if q is not None]
        _v = np.concatenate([q[0] for q in _q])
        _f = np.concatenate([q[1] + o for q, o in zip(_q, np.r_[0, np.cumsum([len(q[0]) for q in _q])[:-1]].astype(int))])
        _uv = np.concatenate([q[2] for q in _q])
        _, _i, _j = np.unique(np.round(_v[:, [0, 2]], 4), axis=0, return_index=True, return_inverse=True)
        r = (_v[_i], _j.reshape(-1)[_f], _uv[_i])
    if r is None:
        continue
    TRI[name] = r
    _MATS[name] = mat
for _k, (_nm, _rgb, _ro) in DRESS_MAT.items():  # the layout-only pieces: same surfaces, own meshes (*_L)
    if _nm not in _MODE:
        _MODE[_nm] = (DZ["side"], "plan", M.get("dress_" + _k) or _dress_mat(_k, _nm, _rgb, _ro))
# (block 1) large-scale ground variation per vertex (COLOR_0 multiplies the tile's colour): world-space noise,
# never repeating, so the 4 m tiles do not read as a grid. Grass: drier / paler and greener / darker patches of 15-80 m
# and a 6-10 m mottle (race-week grass: pale straw with darker green-brown patches); the rest only faint stains.
import shade as SHADE

GC_T = cKDTree(GC)
import lanes as LN


def _lap_sl(P):
    """the foot of each point on the lap's centre line -> metres along the lap, metres to the right of it"""
    L_ = float(gs[-1] + np.linalg.norm(GC[0] - GC[-1]))
    s_ = np.r_[gs[-6:] - L_, gs, L_ + gs[:6]]
    c_ = np.r_[GC[-6:], GC, GC[:6]]
    t_ = np.gradient(c_, axis=0)
    t_ /= np.linalg.norm(t_, axis=1, keepdims=True)
    P = np.asarray(P, float)
    s = gs[GC_T.query(P)[1]].astype(float)
    I = lambda A: np.stack([np.interp(s, s_, A[:, j]) for j in (0, 1)], 1)
    for _ in range(24):
        T = I(t_)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        d = P - I(c_)
        s = s + (d * T).sum(1)
    return s, d[:, 0] * T[:, 1] - d[:, 1] * T[:, 0]


def _lanes():
    if not hasattr(_lanes, "l"):
        _lanes.l = LN.Lanes(
            np.array(json.loads((V2 / "parts/rubber_line.json").read_text()), float),
            _lap_sl,
            float(gs[-1] + np.linalg.norm(GC[0] - GC[-1])),
        )
    return _lanes.l


def _worn(P):
    """tone of the lap's asphalt (lanes.py); its darker rim along the white lines, and one even tone on the roads beside the lap"""
    q, m, lat = _lanes().at(P)
    s = _lap_sl(P)[0]
    hw = np.interp(s, gs, (wl + wr) / 2)
    e = hw - np.abs(lat)
    r = np.clip(e / LN.EDGE_W, 0, 1)
    r = r * r * (3 - 2 * r)
    m = m * (LN.EDGE_DARK + (1 - LN.EDGE_DARK) * r)
    lt = LN.lap_tone(s) - 1
    return np.where(e < -0.35, 0.90, m) * LN.EVEN * (1 + lt * np.clip(1 + e / 40.0, 0, 1)) ** WEA.GAMMA


SOFT_KEYS = (
    "gravel",
    "gravel_track",
    "gravel_worn",
    "soil",
    "earth",
    "lawn",
    "water",
    "ballast",
    "turf",
    "turf_deep",
    "turf_mat",
    "turf_pale",
    "paint_lawn",
)
import weather as WEA, barriers as BRL

_GV = {}


def _gv(k):
    """the places ground_var asks for, made once: where paved ground meets soft ground or gravel (the lap's own edges left out), the barriers, the racing surfaces' and the paving's edges"""
    if k in _GV:
        return _GV[k]
    pts = lambda g, m: shapely.get_coordinates(shapely.segmentize(g, m))
    if k == "rim":
        hard = unary_union([side_c, side_a] + [g for n_, g in DRESS.items() if n_ not in SOFT_KEYS]).buffer(0.02)
        gr = unary_union([DRESS[n_] for n_ in ("gravel", "gravel_track", "gravel_worn") if n_ in DRESS])
        q = np.concatenate([pts(hard.boundary, 1.0), pts(gr.boundary, 1.0)])
        own = DRESS.get("concrete")
        own = None if own is None else gr.buffer(0.15).intersection(own.buffer(0.15))
        q = (
            q if own is None or own.is_empty else q[~shapely.intersects_xy(own, q[:, 0], q[:, 1])]
        )  # a marshals' concrete path through the gravel is bleached to its edges (helicopter over T1)
        gp = polys["GP"].buffer(0.4)
        shapely.prepare(gp)
        q = q[~shapely.contains_xy(gp, q[:, 0], q[:, 1])]
    elif k == "wall":
        q = np.concatenate([pts(_LS(np.array(r_["pts"], float)[:, [0, 2]] * [1, -1]), 1.0) for r_ in _gv("lines") if len(r_["pts"]) > 1])
    elif k == "lines":
        _GV[k] = BRL.lines(N, layout=(None if LY is None else LAYOUT))
        return _GV[k]
    else:
        q = pts({"race": race_all, "paved": paved_all}[k].boundary, 2.0)
    _GV[k] = cKDTree(q)
    return _GV[k]


T1_OLD = (0.014, -0.001, 0.015)  # how the old asphalt outside T1 differs from the rest: the mean of the map there


def _tone_map(P, kind):
    """the slow differences between places that forty 2024 helicopter frames show (fresher grass here, drier there), as a linear factor, (n, 3)"""
    k = {
        "grass": "grass",
        "lawn": "grass",
        "runoff": "runoff",
        "dusty": "runoff",
        "gravel": "gravel",
        "concrete": "concrete",
        "yard": "concrete",
        "slab": "concrete",
    }.get(kind)
    f = V2 / "parts/ground/tone_map.npz"
    if k is None or not f.exists():
        return 1.0
    if not hasattr(_tone_map, "m"):
        _tone_map.m = dict(np.load(f))
    from scipy.ndimage import map_coordinates

    x0, y0, c = _tone_map.m["grid"]
    q = [(P[:, 1] - y0) / c - 0.5, (P[:, 0] - x0) / c - 0.5]
    rd = lambda A: np.stack([map_coordinates(A[..., j], q, order=1, mode="constant", cval=0.0) for j in range(3)], 1)
    o = rd(_tone_map.m[k])
    if (
        kind == "grass" and "verge" in _tone_map.m
    ):  # the mown, trodden strip beside the lap has its own map: browner than the lawns behind it
        w = WEA.step(np.minimum(_gv("race").query(P, distance_upper_bound=20.0)[0], 20.0), 9.0, 16.0)[:, None]
        o = rd(_tone_map.m["verge"]) * (1 - w) + o * w
    if k == "gravel":
        m_ = o.mean(1, keepdims=True)
        o = m_ + 0.4 * (o - m_)  # grit only gets lighter and darker, never warmer or cooler in patches
    if k == "runoff":
        w = WEA.step(-np.hypot(P[:, 0] + 300.0, P[:, 1] + 180.0), -145.0, -126.0)[:, None]
        o = o * (1 - w) + np.array(T1_OLD) * w  # the old asphalt outside T1 is one even grey, without soft patches
    return np.exp(o) ** WEA.GAMMA


def ground_var(V, kind):
    """colour over the tile, per vertex: how uneven real ground is (weather.py) and the soft shade beside stands, banks and walls. Never anything with an outline"""
    P = np.c_[V[:, 0], -V[:, 2]]
    far = lambda k, m: np.minimum(_gv(k).query(P, distance_upper_bound=m)[0], m)
    if kind == "blue":
        return ground_var(V, "runoff") * np.where(
            (np.hypot(P[:, 0] - 60, P[:, 1] - 270) < 95)[:, None], np.array([0.64, 0.65, 0.82]), 1.0
        )  # the three newer pieces outside T8 are far darker and bluer than the one at T14 (race lap 1 of 2024 from the air)
    if kind == "track":
        c = np.repeat((SHADE.at(P, wide=True) * _worn(P) * _patch(P))[:, None], 3, 1)
        c[shapely.contains_xy(DARK_LINK, P[:, 0], P[:, 1])] *= np.array([0.68, 0.68, 0.70])
        k_ = shapely.contains_xy(DARK_10, P[:, 0], P[:, 1]) * WEA.step(np.hypot(P[:, 0] - 486.0, P[:, 1] + 12.0), 20.0, 80.0)
        c *= 1 - k_[:, None] * np.array([0.26, 0.26, 0.23])
        c *= ROAD_BASE * np.array(
            [1.01, 1.0, 1.0]
        )  # the link road before T11 is a newer, darker asphalt; ROAD_BASE: room for scrapes paler than the road
        c *= (1 + 0.012 * WEA.soft(620, 34.0, P))[:, None]
        return np.clip(c, 0, 1)
    if kind not in WEA.TONE:
        return np.clip(np.repeat((0.97 * SHADE.at(P, wide=True))[:, None], 3, 1), 0, 1)
    _dr = far("race", FAR_PATCH + 2.0)
    near, mid = (
        np.maximum.reduce(
            [
                np.clip((23.0 - _dr) / 7.0, 0, 1),
                0.5 * np.clip((FAR_PATCH - 4.0 - _dr) / 8.0, 0, 1),
                (np.abs((P - np.array([424.0, 141.2])) @ np.array([0.8175, 0.5759])) < 11.5) * 1.0
                if kind in ("runway", "runoff")
                else np.zeros(len(P)),
                (np.hypot(P[:, 0] - 804.0, P[:, 1] + 376.0) < 48.0) * 1.0 if kind == "runoff" else np.zeros(len(P)),
            ]
        ),
        np.maximum(np.clip((17.0 - far("paved", 20.0)) / 6.0, 0, 1), np.clip((FAR_PATCH - 4.0 - _dr) / 8.0, 0, 1)),
    )
    along = None
    if kind in WEA.STREAK:  # along the lap, only as far from it as its line still says which way the cars go
        dg = GC_T.query(P, distance_upper_bound=70.0)[0]
        i = np.flatnonzero(dg < 70.0)
        s, d = np.zeros(len(P)), np.zeros(len(P))
        if len(i):
            s[i], d[i] = _lap_sl(P[i])
        along = (s, d, np.where(dg < 70.0, np.clip((58.0 - np.minimum(dg, 70.0)) / 24.0, 0, 1), 0.0))
    c = WEA.colour(
        P, kind, rim=far("rim", 4.0), wall=far("wall", 4.0) if kind == "grass" else None, along=along, near=near, mid=mid
    ) * _tone_map(P, kind)
    if kind == "grass":
        st = _straw(P)[:, None]
        c = (
            c
            * (
                1
                + WEA.step(1.12 - np.hypot((P[:, 0] - 27.0) / 36.0, (P[:, 1] - 518.0) / 17.0), 0.0, 0.35)[:, None]
                * np.array([0.38, 0.48, 0.38])
            )
            * _foot(P)
            * _mud(P)
            * _slope8(P)
            * _bands14(P)
            * _verge10(P)
            * np.array([0.977, 0.934, 1.145])
            * (1 + st * np.array([0.40, 0.08, 0.46]))
            * (1 + _fresh(P)[:, None] * np.array([0.18, 0.26, 0.18]))
        )  # a little greener and paler all round: nine helicopter shots of 2024 against ours
        return np.clip(c * SHADE.at(P)[:, None], 0.25, 1 / GRASS_BASE) * GRASS_BASE
    c = c * SHADE.at(P, wide=True)[:, None]
    if (
        kind == "runway"
    ):  # rain that stands along the wall on the straight's side has left long dark stains on the slabs (race lap 11 of 2024 from above)
        d = 10.5 - ((P - np.array([424.0, 141.2])) @ np.array([0.8175, 0.5759]))
        c = c * (1 - 0.20 * np.clip(1 - d / 3.6, 0, 1) * np.clip(0.55 + 0.6 * WEA.soft(616, 9.0, P), 0, 1))[:, None]
    if kind in ("runway", "runoff"):
        c = c * (WEA.runway(P) ** WEA.GAMMA)[:, None]
    if (
        kind == "runoff"
    ):  # the newer asphalt across the runway's end inside T14: colder and a little darker than the old around it (race 2024 from the air)
        q = P - np.array([445.0, 92.5])
        u, v = q @ np.array([0.5843, -0.8116]), q @ np.array([-0.8116, -0.5843])
        c = (
            c
            * np.where(((u > 444.0) & (u < 487.5) & (v > -22.0) & (v < 1.0))[:, None], np.array([0.90, 0.92, 1.12]), 1.0)
            * np.where(((u > 487.5) & (u < 520.0) & (v > -26.0) & (v < 3.0))[:, None], np.array([1.04, 1.03, 1.08]), 1.0)
        )
    if kind == "runoff":
        c = c * (WEA.apron(P) ** WEA.GAMMA)[:, None]
    if kind == "gravel":
        c = c * _earth10(P)
    if kind == "concrete":  # the service road round T7 is older and dirtier than the rest (2024 television camera there)
        _d, _i = GC_T.query(P)
        c = c * (1 - 0.38 * WEA.step(-np.hypot(P[:, 0] + 120, P[:, 1] - 110), -145.0, -70.0) * (_d < 45))[:, None]
        c = c * (
            1 + _pale(P)[:, None] * (np.array([1.46, 1.36, 1.52]) - 1)
        )  # the marshals' paths outside T1, T8 and T10: bleached, almost pink (2024 from the air)
        c = c * (
            1 + _start_grey(P)[:, None] * (np.array(START_GREY) / np.array(C24) - 1)
        )  # towards the start it turns into the plain grey beside the main stand, over eighty metres and without a line
    if (
        kind == "lawn"
    ):  # the verge along the main straight and the hairpin's end: deep green; the lawn inside T1: yellower (2024 helicopter and pit-entry tower cameras)
        u = (P[:, 0] - 270.57) * 0.22843 - (P[:, 1] + 134.2) * 0.97356
        c = (
            c
            * np.where(((u > 4) & (u < 24))[:, None], np.array([0.43, 0.655, 0.655]), np.array([0.98, 0.90, 0.98]))
            * np.where((np.hypot(P[:, 0] + 288, P[:, 1] + 166) < 46)[:, None], np.array([0.82, 0.93, 0.47]), 1.0)
            * np.where((np.hypot(P[:, 0] - 199, P[:, 1] - 482) < 36)[:, None], np.array([0.86, 1.0, 0.86]), 1.0)
            * _lawn11(P)
            * _lawn67(P)
        )  # and the strip beside the old runway, a little fresher
    return np.clip(c * ROOM.get(kind, 0.95), 0, 1)


PALE = {
    "T1": (
        [
            (-372, -302),
            (-424, -252),
            (-428, -150),
            (-404, -66),
            (-262, -36),
            (-262, -90),
            (-330, -108),
            (-360, -146),
            (-378, -200),
            (-362, -262),
            (-350, -302),
        ],
        1.0,
    ),
    "T3L": (
        [
            (-262, -36),
            (-236, -60),
            (-212, -100),
            (-206, -160),
            (-222, -176),
            (-254, -170),
            (-250, -152),
            (-232, -140),
            (-236, -100),
            (-262, -90),
        ],
        0.95,
    ),  # the marshals' lane inside T3: as bleached as the road it leaves
    "T1S": (
        [
            (-108.0, -236.9),
            (-105.6, -247.1),
            (-143.1, -253.4),
            (-192.4, -262.4),
            (-270.3, -280.4),
            (-348.1, -299.3),
            (-379.1, -307.2),
            (-381.7, -296.1),
            (-350.1, -290.5),
            (-271.6, -275.0),
            (-213.1, -261.5),
            (-154.6, -248.3),
        ],
        0.86,
    ),  # the service road beside the T1 stand: bleached like the paths outside (sprint 2024 from the air)
    "T8": (
        [
            (-52, 150),
            (-30, 234),
            (-18, 292),
            (40, 336),
            (96, 340),
            (140, 322),
            (172, 300),
            (186, 268),
            (150, 290),
            (90, 312),
            (52, 306),
            (12, 268),
            (0, 240),
            (-30, 150),
        ],
        0.70,
    ),
    "T10": (
        [(198, 262), (214, 222), (268, 206), (268, 226), (232, 318), (196, 346), (150, 424), (118, 478), (96, 470), (160, 372), (176, 330)],
        1.0,
    ),
}


def _pale(P):
    """0 .. 1: how bleached the service concrete is there; fades out over ten metres"""
    o = np.zeros(len(P))
    for q, a in PALE.values():
        g = Polygon(q)
        x0, y0, x1, y1 = g.bounds
        i = np.flatnonzero((P[:, 0] > x0 - 10) & (P[:, 0] < x1 + 10) & (P[:, 1] > y0 - 10) & (P[:, 1] < y1 + 10))
        if len(i):
            o[i] = np.maximum(o[i], a * WEA.step(-shapely.distance(g, shapely.points(P[i])), -10.0, 0.0))
    return o


def _start_grey(P):
    """0 .. 1: how far the service road behind the start straight's left wall, and the yard at its end, have turned grey (qualifying 2024 from the air)"""
    q = np.array([270.57, -134.2])
    x, y = (P - q) @ np.array([0.97356, 0.22843]), (P - q) @ np.array([0.22843, -0.97356])
    return (
        WEA.step(-x, -185.0, -100.0)
        * WEA.step(-x, -405.0, -315.0)
        * WEA.step(y, 1.0, 3.0)
        * (y < np.where(x < 72.0, 78.0, 28.0))
        * WEA.step(x, -20.0, 20.0)
    )


def _lawn11(P):
    """the lawn before T12: tan and pale green patches of 3-9 m, paler and less yellow than the others (sprint lap 1 of 2024 from the air), a linear factor, (n, 3)"""
    r = np.hypot(P[:, 0] - 29.0, P[:, 1] - 553.0)
    on = WEA.step(-r, -58.0, -42.0)[:, None]
    a, b = (WEA.soft(660, 7.5, P) + 0.5 * WEA.soft(661, 3.2, P)), (WEA.soft(662, 9.0, P) + 0.5 * WEA.soft(663, 3.6, P))
    q = (
        np.array([0.99, 1.03, 1.17])
        * (1 + WEA.step(a, 0.2, 1.9)[:, None] * np.array([0.07, 0.01, 0.09]))
        * (1 + WEA.step(b, 0.2, 1.9)[:, None] * np.array([-0.03, 0.04, -0.07]))
        * (1 - WEA.step(-b, 0.5, 2.2)[:, None] * np.array([0.08, 0.04, 0.08]))
    )
    return 1 + on * (q**WEA.GAMMA - 1)


def _lawn67(P):
    """the rank strip between the drain and the fence outside T6 to T7 (sprint 2024 from the air): a full, slightly blue green"""
    B = _bankfoot().get("T5 to T8")
    o = np.ones((len(P), 3))
    if B:
        d = cKDTree(np.array(B["pts"], float)).query(P, distance_upper_bound=4.0)[0]
        o[d < 4.0] = np.array([0.56, 0.68, 0.98])
    return o


def _slope8(P):
    """the bank outside T8 below the path lamps (race lap 1 of 2024 from the air): dry straw in long streaks down the slope, fresh green between them, a paler shoulder along the path; a linear factor, (n, 3)"""
    L = np.array(
        [
            (-45.9, 182),
            (-42.8, 191.8),
            (-40.4, 201),
            (-37.6, 211),
            (-34, 221.8),
            (-31, 231),
            (-28, 241),
            (-25, 248.9),
            (-20.6, 259),
            (-16, 270),
            (-11.4, 281),
            (-6.4, 287.5),
            (-1, 294.5),
        ]
    )
    o = np.ones((len(P), 3))
    k = np.flatnonzero((P[:, 0] > -75) & (P[:, 0] < 0) & (P[:, 1] > 178) & (P[:, 1] < 300))
    if not len(k):
        return o
    p = P[k]
    l = shapely.LineString(L)
    g = shapely.points(p)
    d = shapely.distance(l, g)
    t = shapely.line_locate_point(l, g)
    on = p[:, 0] < np.interp(p[:, 1], L[:, 1], L[:, 0])
    st = WEA.step
    q = np.c_[t / 2.1 + d * 0.10, d / 9.0]
    a = WEA.soft(741, 1.0, q) + 0.5 * WEA.soft(742, 1.0, q * [2.3, 1.4]) + 0.4 * WEA.soft(743, 9.0, p)
    w = on * st(t, 2, 14) * st(-t, -118, -104) * st(-d, -15.0, -8.0)
    o[k] = (
        (1 + (w * st(a, -0.3, 1.8))[:, None] * np.array([0.15, 0.05, 0.10]))
        * (1 - (w * st(-a, 0.2, 1.8))[:, None] * np.array([0.13, 0.03, 0.12]))
        * (1 + (w * st(-d, -2.6, -0.6) * 0.7)[:, None] * np.array([0.10, 0.04, 0.10]))
    )
    return o**WEA.GAMMA


def _bands14(P):
    """the verges on the way into T14 lie in broad bands square to the lap, dry and rank by turns (race 2024 from the air, S_180 5-29), a linear factor, (n, 3)"""
    o = np.ones((len(P), 3))
    k = np.flatnonzero(np.hypot(P[:, 0] - 718.0, P[:, 1] + 238.0) < 110.0)
    if not len(k):
        return o
    import ground as _G

    p = P[k]
    d, i = GC_T.query(p)
    sw = _G._frame(N, "GP")[1]
    s = np.interp(np.arange(len(GC)), np.linspace(0, len(GC) - 1, len(sw)), sw)[i]
    t = np.roll(GC, -3, 0)[i] - np.roll(GC, 3, 0)[i]
    q = p - GC[i]
    left = t[:, 0] * q[:, 1] - t[:, 1] * q[:, 0] > 0
    s = s + 1.1 * WEA.soft(750, 4.0, p)
    for a, b, l, f in (
        (4728.0, 4741.0, 0, (0.95, 0.94, 0.97)),
        (4713.0, 4723.0, 0, (1.10, 1.06, 1.08)),
        (4675.5, 4712.0, 0, (0.87, 0.86, 0.93)),
        (4653.0, 4674.5, 0, (1.10, 1.05, 1.06)),
        (4643.0, 4652.0, 0, (0.86, 0.85, 0.90)),
        (4724.0, 4727.5, 0, (0.84, 0.84, 0.88)),
        (4646.0, 4683.0, 1, (1.05, 0.99, 0.98)),
        (4612.0, 4645.0, 1, (0.93, 0.94, 0.95)),
    ):
        o[k] *= 1 + (WEA.step(s, a - 0.8, a + 0.8) * WEA.step(-s, -b - 0.8, -b + 0.8) * (left == bool(l)) * (d < 24.0))[:, None] * (
            np.array(f) ** WEA.GAMMA - 1
        )
    return o


def _verge10(P):
    """the left verge from T10 on (sprint 2024 from the air, frames 58-62 laid flat): worn brown-olive with darker blotches, not fresh; a linear factor, (n, 3)"""
    import ground as _G

    o = np.ones((len(P), 3))
    k = np.flatnonzero((P[:, 0] > 90) & (P[:, 0] < 300) & (P[:, 1] > 190) & (P[:, 1] < 510))
    if not len(k):
        return o
    p = P[k]
    d, i = GC_T.query(p)
    sw = _G._frame(N, "GP")[1]
    s = np.interp(np.arange(len(GC)), np.linspace(0, len(GC) - 1, len(sw)), sw)[i]
    t = np.roll(GC, -3, 0)[i] - np.roll(GC, 3, 0)[i]
    q = p - GC[i]
    left = t[:, 0] * q[:, 1] - t[:, 1] * q[:, 0] > 0
    w = left * WEA.step(s, 2684, 2712) * WEA.step(-s, -2985, -2940) * WEA.step(-d, -27.0, -19.0)
    a = WEA.soft(821, 8.0, p) + 0.6 * WEA.soft(822, 3.6, p)
    o[k] = (
        (1 + w[:, None] * np.array([0.02, -0.085, -0.03])) * (1 - (w * WEA.step(a, 0.2, 1.9))[:, None] * np.array([0.12, 0.13, 0.10]))
    ) ** WEA.GAMMA
    return o


def _earth10(P):
    """the bare strip behind the tyre walls from T10 to T11: grass comes through it in olive patches, darker where water stood; a linear factor, (n, 3)"""
    o = np.ones((len(P), 3))
    k = np.flatnonzero((P[:, 0] > 90) & (P[:, 0] < 300) & (P[:, 1] > 190) & (P[:, 1] < 510))
    if not len(k) or "earth" not in DRESS:
        return o
    g = shapely.union_all(DRESS["earth"]).buffer(0.05)
    k = k[shapely.contains_xy(g, P[k, 0], P[k, 1])]
    if len(k):
        p = P[k]
        a = WEA.step(WEA.soft(831, 4.6, p) + 0.5 * WEA.soft(832, 2.3, p), 0.0, 1.5)[:, None]
        o[k] = 1 - a * np.array([0.26, 0.14, 0.34])
    return o


def _straw(P):
    """how dry the grass is: the long bank left of T4-T6 has a straw-coloured stretch in the 2024 walk (202-214 s) and is green from T5 on (helicopter, sprint lap 16); fades out over tens of metres on every side"""
    import ground as _G

    f = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
    d, i = GC_T.query(P)
    sw = _G._frame(N, "GP")[1]
    s = np.interp(np.arange(len(GC)), np.linspace(0, len(GC) - 1, len(sw)), sw)[i]
    t = np.roll(GC, -3, 0)[i] - np.roll(GC, 3, 0)[i]
    q = P - GC[i]
    r = np.hypot(
        (P[:, 0] - 27.0) / 36.0, (P[:, 1] - 518.0) / 17.0
    )  # and the mound between T12's lawn and the car park (sprint lap 1 from the air)
    return np.maximum(
        f((d - 11) / 14) * f((92 - d) / 34) * f((s - 1090) / 110) * f((1330 - s) / 120) * 0.6 * (t[:, 0] * q[:, 1] - t[:, 1] * q[:, 0] > 0),
        1.15 * f((1.12 - r) / 0.35),
    )


def _mud(P):
    """wet, trodden places in the grass, brown and dark, far wider than they are strong and without an edge (sprint 2024 from the air), a linear factor, (n, 3): beside T10's exit past the gravel's end; (x, y, half length, half width, the long side's direction, how much)"""
    f = np.zeros(len(P))
    for k, (x, y, a, b, h, g) in enumerate(
        (
            (208.0, 390.0, 21.0, 13.0, 118.0, 1.0),
            (222.0, 392.0, 9.0, 5.0, 118.0, 0.9),
            (194.0, 402.0, 10.0, 5.0, 160.0, 0.7),
            (205.0, 414.0, 12.0, 4.0, 139.0, 0.5),
            (-349.0, 250.3, 9.0, 6.0, 138.0, 0.8),
            (231.8, 162.5, 5.5, 2.4, 105.0, 0.5),
            (231.0, 152.0, 3.6, 2.2, 105.0, 0.4),
            (238.0, 281.0, 25.0, 6.0, 120.0, 0.44),
            (246.5, 265.5, 9.0, 4.0, 120.0, 0.30),
            (253.0, 421.0, 17.0, 9.0, 122.0, 0.62),
            (246.0, 438.0, 9.0, 6.0, 100.0, 0.36),
            (262.0, 408.0, 11.0, 6.0, 122.0, 0.40),
            (190.5, 397.5, 5.0, 3.0, 118.0, 0.40),
        )
    ):
        q = P - np.array([x, y])
        c, s = np.cos(np.radians(h)), np.sin(np.radians(h))
        r = np.hypot((q[:, 0] * c + q[:, 1] * s) / a, (q[:, 1] * c - q[:, 0] * s) / b)
        i = np.flatnonzero(r < 1.6)
        if len(i):
            r_ = r[i] + 0.22 * np.clip(WEA.soft(640 + k, 5.0, P[i]), -1.5, 1.5)
            f[i] = np.maximum(f[i], g * np.clip((1.15 - r_) / 0.75, 0, 1) ** 1.3)
    return 1 - f[:, None] * (1 - np.array([0.55, 0.46, 0.60]))


def _foot(P):
    """the ground along the foot of the bank outside T5 to T8 (sprint 2024 from the air), what the eye sees raised to a linear factor, (n, 3). Before T6: a brown worn edge beside the road, behind the drain and the
    fence a bright fresh strip, then the trodden way where the people stand, then deep green. From T6 on: rank dark weeds along the fence, here and there. Every band wanders and fades, none has an edge"""
    out = np.ones((len(P), 3))
    B = _bankfoot().get("T5 to T8")
    if not B:
        return out
    L_ = np.array(B["pts"], float)
    q = np.repeat(np.arange(len(L_) - 1), 4)
    t = np.tile(np.arange(4) / 4, len(L_) - 1)[:, None]
    Q = L_[q] * (1 - t) + L_[q + 1] * t
    g = np.gradient(Q, axis=0)
    g /= np.linalg.norm(g, axis=1, keepdims=True)
    m = np.c_[-g[:, 1], g[:, 0]] * B["side"]
    d, i = cKDTree(Q).query(P, distance_upper_bound=34.0)
    k = np.flatnonzero(d < 34.0)
    if not len(k):
        return out
    p, i = P[k], i[k]
    e = ((p - Q[i]) * m[i]).sum(1)
    y = Q[i][:, 1]
    x = Q[i][:, 0]
    w1, w2, w3 = WEA.soft(701, 9.0, p), WEA.soft(702, 24.0, p), WEA.soft(703, 5.0, p)
    st = WEA.step
    on = e > -0.4
    a = st(y, 84.0, 112.0) * st(-y, -352.0, -318.0) * (x < -375.0)
    u = np.arange(len(Q))[i] / len(Q)
    b = (1 - a) * (y > 100.0) * st(-u, -0.80, -0.62)

    def mix(w, f):
        out[k] *= 1 + (np.clip(w, 0, 1) * on)[:, None] * (np.array(f) - 1)

    mix(a * st(-e, -2.7 - 0.4 * w1, -1.7 - 0.4 * w1), (0.93, 0.83, 0.78))
    mix(a * st(e, 2.3, 3.8) * st(-e, -9.6 - 1.2 * w1, -7.4 - 1.2 * w1) * (0.85 + 0.15 * w2), (0.92, 1.05, 0.74))
    mix(a * st(e, 8.4 + w1, 10.6 + w1) * st(-e, -16.0 - 1.6 * w1, -13.0 - 1.6 * w1) * (0.8 + 0.2 * w3), (1.10, 1.00, 0.98))
    mix(a * st(e, 14.0 + w1, 18.0 + w1) * st(-e, -34.0, -27.0) * (0.65 + 0.35 * w2), (0.80, 0.92, 0.70))
    mix(b * st(-e, -3.0, -1.8) * (0.5 + 0.4 * w1), (0.96, 1.03, 0.90))
    mix(b * st(e, 2.4, 3.8) * st(-e, -10.0 - 2.0 * w1, -6.0 - 1.5 * w1) * st(w1 + 0.5 * w2, -0.9, 0.7), (0.88, 0.98, 0.80))
    mix(b * st(e, 7.0, 11.0) * st(-e, -34.0, -24.0) * st(w2 + 0.4 * w1, 0.1, 1.4), (1.04, 1.01, 0.99))
    return out**WEA.GAMMA


def _fresh(P):
    """how fresh the grass is: both verges of the back straight's second half and T14's island are a fuller green (race laps 1, 11 and 12 of 2024 from above); fades out over 200 m along the lap, 25 m away from it"""
    import ground as _G

    f = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
    d, i = GC_T.query(P)
    sw = _G._frame(N, "GP")[1]
    s = np.interp(np.arange(len(GC)), np.linspace(0, len(GC) - 1, len(sw)), sw)[i]
    return f((48 - d) / 25) * f((s - 4050) / 200) * f((5230 - s) / 120)


PATCHES = [(2448.0, 2468.5, 1.13)]  # lap s from, to, how much paler: newer asphalt laid across the road (2024 walk, 448-452 s)


def _patch(P):
    """how much paler the road is at P: the patches laid across it"""
    import ground as _G

    d, i = GC_T.query(P)
    q = np.ones(len(P))
    sw = _G._frame(N, "GP")[1]
    sw = np.interp(np.arange(len(GC)), np.linspace(0, len(GC) - 1, len(sw)), sw)[i]
    for a, b, k in PATCHES:
        q[(sw > a) & (sw < b) & (d < 7.2)] = k
    return q


ROAD_BASE = 0.56
LINK_TIP = to_m(np.array([[-152.2, 662.6]]))[0]
DARK_LINK = (
    polys["C_T11T13"].difference(polys["GP"].buffer(-0.05)).buffer(0.02)
)  # (its white line parts it from the track: the colour changes under the paint)

DARK_10 = unary_union([polys[k] for k in ("C_INNER_T10", "C_INNER_LINK") if k in polys]).difference(polys["GP"].buffer(-0.05)).buffer(0.02)
shapely.prepare(
    DARK_10
)  # the link road after T10 is the darkest asphalt there (race replay from the air 2024); it pales over sixty metres on its way to the pit entry, where three roads meet in one tone
TRL = {}
for name, g in LOCAL.items():
    dz, mode, mat = _MODE[name]
    r = triangulate(_dens(g), dz, mode)
    if r is not None:
        TRL[name] = r
        _MATS[name] = mat
# weld every ground surface's vertices together: two surfaces meeting along an
# edge each got their own copy of its points, a fraction of a millimetre apart after the boolean operations (the ground
# dressing's clean-up moves them by float noise), and the gap showed as dotted hairline cracks along every seam. Points
# within WELD m of each other now share one position (the first one), and take their height from it.
WELD = 0.003
_names = [(TRI, k) for k in TRI] + [(TRL, k) for k in TRL]  # the shared surfaces first: a layout's own pieces never move them
_all = np.concatenate([np.c_[D_[k][0][:, 0], -D_[k][0][:, 2]] for D_, k in _names])
_tree = cKDTree(_all)
_rep = np.arange(len(_all))
for _i, _j in sorted(_tree.query_pairs(WELD)):  # pairs (i < j): j takes i's representative
    _rep[_j] = _rep[_i] if _rep[_i] < _rep[_j] else _rep[_j]
_P = _all[_rep]
_o = 0
_moved = int((_rep != np.arange(len(_all))).sum())


def _tyre_marks(V, F):
    import tyre_marks as TM, ground as _G

    cw, sw, lw = _G._frame(N, "GP")
    lw = lw / np.linalg.norm(lw, axis=1, keepdims=True)

    def xy(s, t):
        return to_m(np.c_[[np.interp(s, sw, cw[:, i]) + t * np.interp(s, sw, lw[:, i]) for i in (0, 1)]].T)

    dark, pale = TM.ribbons(TM.DARK, xy), TM.ribbons(TM.PALE, xy)
    n0 = len(F)
    joints = [
        _LS(xy(np.full(5, s), np.linspace(-6.9, 6.9, 5))) for a, b, _ in PATCHES for s in (a, b)
    ]  # the tarred joints of the paler patches
    V, F, md = TM.refine(V, F, dark + joints, TM.DEPTH + [0.30] * len(joints))
    V, F, mp = TM.refine(V, F, pale, [0.30] * len(pale))
    md = np.r_[md, np.zeros(len(V) - len(md))]  # (the pale scrapes lie where there are no dark marks)
    return V, F, np.clip(ground_var(V, "track") * (1 - md + mp)[:, None], 0, 1), len(F) - n0


# (every circuit under 30 MB) the ground thinned as ONE mesh (thin.py): flat stretches lose their inner points, and
# where nobody drives (over 45 m from every lap) edges between two surfaces lose points too, both sides together (no
# cracks). Racing surfaces and every edge within 6 m of a lap keep every point; up to 45 m out edges keep their corners and painted words every point. Physics = these triangles.
def _bent(V, e=1.5, lim=0.03):
    """where the ground turns by more than lim over e metres (the crest and foot of a bank)"""
    P = np.c_[V[:, 0], -V[:, 2]]
    h = height(
        np.concatenate(
            [P] + [P + np.array(d) * e for d in ((1, 0), (-1, 0), (0, 1), (0, -1), (0.7, 0.7), (-0.7, -0.7), (0.7, -0.7), (-0.7, 0.7))]
        )
    ).reshape(9, -1)
    return (
        np.maximum.reduce(
            [np.abs(h[1] + h[2] - 2 * h[0]), np.abs(h[3] + h[4] - 2 * h[0]), np.abs(h[5] + h[6] - 2 * h[0]), np.abs(h[7] + h[8] - 2 * h[0])]
        )
        > lim
    )


def _thin_ground():
    import thin as TH, time

    t0 = time.time()
    VV, FF, UU, AA, LL, rng, o, n0 = [], [], [], [], [], [], 0, 0
    KEEP = ("Road", "PitLane", *PIT_NAMES.values(), "Road_Layouts", "Road_Verge", "Road_Lines", "Road_Lines_Yellow")
    lap_ = shapely.segmentize(unary_union([road, mgeom(venue_laps())]).boundary, 2.0)
    lt = cKDTree(shapely.get_coordinates(lap_))
    for D_, k in _names:
        V_, F_, UV_ = D_[k]
        e_ = np.sort(np.r_[F_[:, [0, 1]], F_[:, [1, 2]], F_[:, [2, 0]]], 1)
        _, i_, c_ = np.unique(e_[:, 0].astype(np.int64) * len(V_) + e_[:, 1], return_index=True, return_counts=True)
        edge = np.zeros(len(V_), bool)
        be_ = e_[i_[c_ == 1]]
        edge[be_.reshape(-1)] = True
        ud_ = V_[be_[:, 1]][:, [0, 2]] - V_[be_[:, 0]][:, [0, 2]]
        ud_ /= np.maximum(np.linalg.norm(ud_, axis=1, keepdims=True), 1e-9)
        tn_ = np.zeros((len(V_), 2))
        np.add.at(tn_, be_[:, 0], ud_)
        np.add.at(tn_, be_[:, 1], -ud_)
        fixed_ = (np.hypot(*tn_.T) > 0.15) | (
            edge & (k in ("Paint_Runoff_White", "Paint_Runoff_Yellow"))
        )  # a corner of an edge (more than 9 degrees) and every point of a painted word: the thinning cut corners off by up to 0.7 m
        dl_ = lt.query(np.c_[V_[:, 0], -V_[:, 2]], distance_upper_bound=NEAR_GP_M)[0]
        near, beside = dl_ < NEAR_GP_M, dl_ < 6.0
        keep_ = np.full(len(V_), k in KEEP)
        bend_ = _bent(V_) if k not in KEEP and k != "Lake_Water" else keep_  # a bank keeps its points: thinned, its shading ran in tongues
        tl = MAT_TILE.get(_MATS[k])
        a_ = ground_var(V_, tl[1]).mean(1) if tl and k not in KEEP else np.ones(len(V_))
        VV.append(V_)
        FF.append(F_ + o)
        UU.append(UV_)
        AA.append(a_)
        LL.append(
            np.c_[
                keep_ | (beside & edge) | (near & fixed_),
                keep_ | near | bend_,
                keep_
                | bend_
                | (lt.query(np.c_[V_[:, 0], -V_[:, 2]], distance_upper_bound=140.0)[0] < 140.0)
                | (edge & (k == "Lake_Water")),
            ]
        )
        rng.append((o, o + len(V_)))
        o += len(V_)
        n0 += len(F_)
    V_, F_, A_, L_ = np.concatenate(VV), np.concatenate(FF), np.concatenate(AA)[:, None], np.concatenate(LL)
    # a locked point locks every surface's copy of it
    _, inv = np.unique(np.round(V_[:, [0, 2]], 4), axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    hi_, lo_ = np.full(inv.max() + 1, -1e9), np.full(inv.max() + 1, 1e9)
    np.maximum.at(hi_, inv, V_[:, 1])
    np.minimum.at(lo_, inv, V_[:, 1])
    L_ |= ((hi_ - lo_) > 1e-6)[inv][:, None]  # copies at different heights would thin differently: they stay
    L_ = np.stack([np.bincount(inv, L_[:, j])[inv] > 0 for j in (0, 1, 2)], 1)
    c0 = V_.mean(0)
    F2 = TH.simplify([(V_ - c0, F_, A_, False, [(0.004, 0, [0.075], L_[:, 0]), (0.06, 0, [0.55], L_[:, 1]), (0.25, 0, [0.9], L_[:, 2])])])[
        0
    ]
    for (D_, k), (a, b) in zip(_names, rng):
        f = F2[(F2[:, 0] >= a) & (F2[:, 0] < b)] - a
        assert f.min() >= 0 and f.max() < b - a
        if k in KEEP and len(f) != len(D_[k][1]):  # only triangles without any area may go
            ar = lambda f_: float(np.linalg.norm(np.cross(*(D_[k][0][f_[:, j]] - D_[k][0][f_[:, 0]] for j in (1, 2))), axis=1).sum() / 2)
            print(f"  thinning: {k}: {len(D_[k][1]) - len(f)} empty triangles dropped")
            assert abs(ar(f) - ar(D_[k][1])) < 0.05, (k, ar(D_[k][1]), ar(f))
        f, v, u = TH.compact(f, D_[k][0], D_[k][2])
        D_[k] = (v, f, u)
    print(f"  ground thinned: {n0} -> {len(F2)} triangles ({time.time() - t0:.0f} s)")


for D_, k in _names:
    V_, F_, UV_ = D_[k]
    n_ = len(V_)
    Pk = _P[_o : _o + n_]
    _o += n_
    D_[k] = (np.c_[Pk[:, 0], height(Pk) + (V_[:, 1] - height(np.c_[V_[:, 0], -V_[:, 2]])), -Pk[:, 1]], F_, UV_)
_thin_ground()


def _shores():
    """the stone wall round every lake and stream, from the ground's edge to under the water (the shared and the layout's own water as one: no wall where they meet)"""
    D = [D_["Lake_Water"] for D_ in (TRI, TRL) if "Lake_Water" in D_]
    if not D:
        return
    PJ = json.loads((V2 / "lake.json").read_text())
    PW = shapely.union_all([shapely.Polygon(w_[0]).buffer(3.0) for w_ in PJ["water"]])
    inp = lambda V: shapely.contains_xy(
        PW, V[:, 0], -V[:, 2]
    )  # the paddock's pond: one level, lower than the others (its houses stand on columns)
    for d in D:
        d[0][inp(d[0]), 1] = PJ["level"]
    V_ = np.concatenate([d[0] for d in D])
    F_ = np.concatenate([d[1] + o for d, o in zip(D, np.r_[0, np.cumsum([len(d[0]) for d in D])[:-1]].astype(int))])
    _, f0, iv = np.unique(np.round(V_[:, [0, 2]], 2), axis=0, return_index=True, return_inverse=True)
    V_, F_ = V_[f0], iv.reshape(-1)[F_]
    e = np.r_[F_[:, [0, 1]], F_[:, [1, 2]], F_[:, [2, 0]]]
    k_ = np.sort(e, 1)
    _, i_, c_ = np.unique(k_[:, 0].astype(np.int64) * len(V_) + k_[:, 1], return_index=True, return_counts=True)
    j_ = i_[c_ == 1]
    e = e[j_]
    third = V_[F_[j_ % len(F_)].sum(1) - e.sum(1)]
    n = len(e)
    a, b = V_[e[:, 0]], V_[e[:, 1]]
    pa, pb = inp(a), inp(b)
    hg = lambda P, q: np.c_[np.zeros(n), np.where(q, height(np.c_[P[:, 0], -P[:, 2]]) - PJ["level"] + DZ["side"], -WATER_DZ), np.zeros(n)]
    ua, ub = hg(a, pa), hg(b, pb)
    nn = np.c_[-(b - a)[:, 2], np.zeros(n), (b - a)[:, 0]]
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
    sg = ((third - a) * nn).sum(1)
    s0 = np.sign(sg.sum())
    print(
        f"  shores: {int((np.sign(sg) != s0).sum())} of {n} edges on slivers, at most {np.abs(sg[np.sign(sg) != s0]).max(initial=0):.3f} m"
    )
    nn *= s0
    vn = np.zeros((len(V_), 3))
    np.add.at(vn, e[:, 0], nn)
    np.add.at(vn, e[:, 1], nn)
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-9)
    P_ = np.concatenate(
        [a - [0, 0.12, 0] + vn[e[:, 0]] * (0.95 * pa[:, None]), b - [0, 0.12, 0] + vn[e[:, 1]] * (0.95 * pb[:, None]), b + ub, a + ua]
    )
    q = np.arange(n)
    L_ = np.linalg.norm(b - a, axis=1)
    F = np.r_[np.c_[q, q + n, q + 2 * n], np.c_[q, q + 2 * n, q + 3 * n]]
    u = np.r_[np.zeros(n), L_, L_, np.zeros(n)] / 3.0
    v = np.r_[np.zeros(2 * n), np.full(2 * n, 0.29)]
    c3 = np.cross(P_[F[:, 1]] - P_[F[:, 0]], P_[F[:, 2]] - P_[F[:, 0]])
    fl = (c3 * nn[F[:, 0] % n]).sum(1) < 0
    F[fl] = F[fl][:, ::-1]  # they face the water
    rb = pa[F[:, 0] % n]
    RM = _gmat("Shore_Rubble", "rubble", maps=("color", "normal"))
    us = np.r_[np.zeros(n), L_, L_, np.zeros(n)]
    us = (us + np.tile(np.einsum("ij,ij->i", a, np.c_[-nn[:, 2], 0 * L_, nn[:, 0]]), 4)) / 3.0
    vs = np.r_[np.zeros(2 * n), np.full(2 * n, 2.1)] / 3.0
    # the stone wall as one long band with shared corners, its picture running on along it: half the download of four corners a piece
    un = nn / (np.linalg.norm(nn, axis=1, keepdims=True) + 1e-9)
    sg = np.flatnonzero(~pa)
    go = {int(e[i, 0]): int(i) for i in sg}
    come = {int(e[i, 1]) for i in sg}
    left = set(int(i) for i in sg)
    PW_, NW_, UW_, FW_ = [], [], [], []
    m_ = 0
    for i0 in [int(i) for i in sg if int(e[i, 0]) not in come] + [int(i) for i in sg]:
        ch = []
        i = i0
        while i is not None and i in left:
            left.discard(i)
            ch.append(i)
            i = go.get(int(e[i, 1]))
        if not ch:
            continue
        ch = np.array(ch)
        br = np.flatnonzero((un[ch][1:] * un[ch][:-1]).sum(1) < 0.80) + 1
        l0 = 0.0
        for r_ in np.split(ch, br):
            k = len(r_)
            id_ = np.r_[e[r_, 0], e[r_[-1], 1]]
            X = V_[id_]
            h_ = np.concatenate([ua[r_], ub[r_[-1:]]])
            nv = np.zeros((k + 1, 3))
            nv[:-1] += un[r_]
            nv[1:] += un[r_]
            nv /= np.linalg.norm(nv, axis=1, keepdims=True) + 1e-9
            cu = l0 + np.r_[0, np.cumsum(L_[r_])]
            l0 = cu[-1] % 3.0
            c = np.arange(k)
            PW_.append(np.concatenate([X - [0, 0.12, 0], X + h_]))
            NW_.append(np.r_[nv, nv])
            UW_.append(np.c_[np.r_[cu, cu] / 3.0, np.r_[np.zeros(k + 1), np.full(k + 1, 0.29)]])
            f_ = np.r_[np.c_[c, c + 1, c + k + 2], np.c_[c, c + k + 2, c + k + 1]]
            f_[np.r_[fl[r_], fl[r_ + n]]] = f_[np.r_[fl[r_], fl[r_ + n]]][:, ::-1]
            FW_.append(f_ + m_)
            m_ += 2 * k + 2
    if PW_:
        PW_ = np.concatenate(PW_)
        w.tri_mesh(
            "Lake_Shore",
            PW_,
            np.concatenate(FW_),
            np.concatenate(UW_),
            PLAIN["concrete"],
            N=np.concatenate(NW_),
            COL=np.full((len(PW_), 3), 0.62),
        )
        print(f"  shore wall: {n} pieces, {len(PW_)} corners")
    for nm_, q_, uv_, mt_, c_ in (("Lake_Rubble", rb, np.c_[us, vs], RM, 1.0),):
        if q_.any():
            w.tri_mesh(
                nm_,
                P_,
                F[q_],
                uv_,
                mt_,
                N=np.tile((nn + [0, 0.45, 0]) / 1.0966 if nm_ == "Lake_Rubble" else nn, (4, 1)),
                COL=np.full((len(P_), 3), c_),
            )
    print(f"  shores: {L_.sum():.0f} m of stone wall, {L_[pa].sum():.0f} m of it the pond's")


_shores()
TURN = {
    "yard": ((0.0, 0.0), (0.97355943, 0.22843388)),
    "runway": ((424.0 + 10.5 * 0.8176, 141.2 + 10.5 * 0.5758), (-0.5758, 0.8176)),
}  # slabs that lie square to something: a corner, the way they run


def ground_uv(V, kind, m):
    """world metres / the tile's size, turned for the slabs"""
    P = np.c_[V[:, 0], -V[:, 2]]
    if kind not in TURN:
        return P / m
    o, e = np.array(TURN[kind])
    q = P - o
    return np.c_[q @ e, q @ np.array([-e[1], e[0]])] / m


def road_uv(V, F, C, m):
    """the road's own grain and streaks run along the road: u = metres to the side, v = metres along the lap, both / m (a whole number of tiles a lap). Returns V, F, C too: the triangles over the lap's
    start get their own points"""
    L_ = float(gs[-1] + np.linalg.norm(GC[0] - GC[-1]))
    s_ = np.r_[gs[-6:] - L_, gs, L_ + gs[:6]]
    c_ = np.r_[GC[-6:], GC, GC[:6]]
    t_ = np.gradient(c_, axis=0)
    t_ /= np.linalg.norm(t_, axis=1, keepdims=True)
    P = np.c_[V[:, 0], -V[:, 2]]
    s = gs[cKDTree(GC).query(P)[1]].astype(float)
    I = lambda A: np.stack([np.interp(s, s_, A[:, j]) for j in (0, 1)], 1)
    for _ in range(24):
        T = I(t_)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        d = P - I(c_)
        s = s + (d * T).sum(1)  # the foot of the point on the centre line
    lat = d[:, 0] * T[:, 1] - d[:, 1] * T[:, 0]
    n = round(L_ / m)
    v = s / L_ * n
    w_ = v[F]
    over = np.ptp(w_, axis=1) > n / 2
    if over.any():
        q = np.unique(F[over][w_[over] < n / 2])
        new = np.full(len(V), -1)
        new[q] = len(V) + np.arange(len(q))
        F = F.copy()
        F[over] = np.where(w_[over] < n / 2, new[F[over]], F[over])
        V, C, lat, v = np.r_[V, V[q]], np.r_[C, C[q]], np.r_[lat, lat[q]], np.r_[v, v[q] + n]
    bad = np.ptp(v[F], axis=1).max()
    assert bad < 12, bad
    return V, F, C, np.c_[lat / m, v]


def way_uv(V, F, C, m):
    """the link roads, the pit lane and the strip beside the lap: the same grain, along the road each triangle belongs to (the nearest centre line, the lap's own included)"""
    P = np.c_[V[:, 0], -V[:, 2]]
    q = P[F].mean(1)
    W_ = [("GP", GC, None)]
    D = [cKDTree(GC).query(q)[0] - np.interp(gs[cKDTree(GC).query(q)[1]], gs, (wl + wr) / 2)]
    for k_, r_ in N["roads"].items():
        if not (k_.startswith("C_") or k_ == "PIT"):
            continue
        c = to_m(np.asarray(r_["centre"], float))
        c = np.asarray(shapely.segmentize(_LS(c), 2.0).coords)
        h = float(np.mean(r_["width"])) / 2
        D.append(cKDTree(c).query(q)[0] - h)
        e = lambda a, b: a + (a - b) / np.linalg.norm(a - b) * np.arange(40.0, 0, -2.0)[:, None]
        c = np.r_[e(c[0], c[2]), c, e(c[-1], c[-3])[::-1]]
        W_.append((k_, c, h))
    own = np.argmin(np.array(D), 0)
    O = [[], [], [], []]
    o = 0
    for i, (k_, c, h) in enumerate(W_):
        f = F[own == i]
        if not len(f):
            continue
        u_, f = np.unique(f.reshape(-1), return_inverse=True)
        f = f.reshape(-1, 3)
        v_, c_ = V[u_], None if C is None else np.asarray(C)[u_]
        if h is None:
            v_, f, c_, uv = road_uv(v_, f, c_, m)
        else:
            p_ = P[u_]
            s_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]
            t_ = np.gradient(c, axis=0)
            s = s_[cKDTree(c).query(p_)[1]].astype(float)
            I = lambda A: np.stack([np.interp(s, s_, A[:, j]) for j in (0, 1)], 1)
            for _ in range(16):
                T = I(t_)
                T /= np.linalg.norm(T, axis=1, keepdims=True)
                d = p_ - I(c)
                s = s + (d * T).sum(1)
            uv = np.c_[d[:, 0] * T[:, 1] - d[:, 1] * T[:, 0], s] / m
        for a_, b_ in zip(O, (v_, f + o, c_, uv)):
            a_.append(b_)
        o += len(v_)
        print(f"  {k_}: {len(f)} triangles along it")
    return np.concatenate(O[0]), np.concatenate(O[1]), None if C is None else np.concatenate(O[2]), np.concatenate(O[3])


def _old_link(V, F):
    """which triangles of the layouts' roads lie before, on and beyond the old runway; the last: where the inner link crosses it"""
    q = V[F].mean(1)
    a, b, c = (shapely.contains_xy(g, q[:, 0], -q[:, 2]) for g in (OLD_LINK, OLD_RWY, RWY_10))
    return ~a & ~c, a & b, a & ~b, c


import frame as _FRT

_TWT = cKDTree(_FRT.tall_line())
_CUTM = {}
for D_, k in _names:
    n_ = len(D_[k][0])
    nm = VIS_NAME.get(k, k) + ("_L" if D_ is TRL else "")
    V_, F_, UV_ = D_[k]
    tl = MAT_TILE.get(_MATS[k])
    if tl:  # textured: UV = world metres / the tile's size, the road's own UV runs across its width; physics keeps TRI's UV
        UV_ = ground_uv(V_, *tl[::-1])
        C_ = ground_var(V_, tl[1])
        if k == "Road":  # old tyre marks: the drawn road cut along them and coloured (v2/tyre_marks.py); physics keeps TRI
            _n0 = len(F_)
            V_, F_ = LN.split(V_, F_, _lanes().at(np.c_[V_[:, 0], -V_[:, 2]])[0], LN.STEPS)[:2]
            C_ = ground_var(V_, tl[1])
            print(f"  road lanes: {len(F_) - _n0} triangles added to {_n0}")
            V_, F_, C_, _nt = memo(
                "tyremarks",
                (
                    V_,
                    F_,
                    N["roads"]["GP"]["centre"],
                    N["roads"]["GP"]["width"],
                    key_of(ground_var(V_, "track")),
                    src("tyre_marks.py", "ground.py"),
                ),
                lambda: _tyre_marks(V_, F_),
            )
            V_, F_, C_, UV_ = road_uv(V_, F_, C_, tl[0])
            print(f"  tyre marks: {_nt} triangles added")
        elif k == "Road_Layouts" and not _old_link(V_, F_)[0].all():  # the parts over and beyond the old runway
            _z = _old_link(V_, F_)
            for sel, mt_, q_, n1_ in (
                (_z[1], "dress_runoff_grey", 1.0, "_Runway"),
                (_z[2], "dress_runoff_grey", 0.86, "_Old"),
                (_z[3], "dress_runway", 1.0, "_Runway_In"),
            ):
                if sel.any():
                    u_, i_ = np.unique(F_[sel].reshape(-1), return_inverse=True)
                    w.tri_mesh(
                        nm + n1_,
                        V_[u_],
                        i_.reshape(-1, 3),
                        ground_uv(V_[u_], *MAT_TILE[M[mt_]][::-1]),
                        M[mt_],
                        COL=ground_var(V_[u_], MAT_TILE[M[mt_]][1]) * q_,
                    )
            V_, F_, C_, UV_ = way_uv(np.asarray(V_), np.asarray(F_)[_z[0]], C_, tl[0])
        elif k in ("Road_Layouts", "Road_Verge", "PitLane"):
            V_, F_, C_, UV_ = way_uv(np.asarray(V_), np.asarray(F_), C_, tl[0])
        # the raised ground behind the tall T3 wall lies over the lower ground's cells of the game's baked cover: cut-out there too, same look (W.material)
        up = (
            _TWT.query(np.c_[V_[F_].mean(1)[:, 0], -V_[F_].mean(1)[:, 2]], distance_upper_bound=16.0)[0] < 16.0
            if k != "Road"
            else np.zeros(len(F_), bool)
        )
        if up.any():
            if _MATS[k] not in _CUTM:
                _m = json.loads(json.dumps(w.mats[_MATS[k]]))
                _m.update(name=_m["name"] + "_T3", alphaMode="MASK", alphaCutoff=0.4)
                w.mats.append(_m)
                _CUTM[_MATS[k]] = len(w.mats) - 1
            for sel, nm_, mt_ in ((~up, nm, _MATS[k]), (up, nm + "_T3", _CUTM[_MATS[k]])):
                if sel.any():
                    u_, i_ = np.unique(F_[sel].reshape(-1), return_inverse=True)
                    w.tri_mesh(nm_, V_[u_], i_.reshape(-1, 3), UV_[u_], mt_, COL=None if C_ is None else np.asarray(C_)[u_])
        else:
            w.tri_mesh(nm, V_, F_, UV_, _MATS[k], COL=C_)
    else:
        w.tri_mesh(nm, *D_[k], _MATS[k])
    print(f"  {nm:22s} {n_:8d} verts {len(F_):8d} tris")


def _marks():
    """the soft marks on the hard ground (marks.py): blacked-out paint and tar at T14, moss and rain on the old runway, rubber on the run-offs, dust where the marshals' tracks reach the asphalt"""
    import marks as MK, fringe as FG, ground as _G, time

    t0 = time.time()
    cw, sw, lw = _G._frame(N, "GP")
    lw = lw / np.linalg.norm(lw, axis=1, keepdims=True)
    W_ = {r["id"]: to_m(np.asarray(r["d"]["pts"], float)[:, :2]) for r in json.loads((V2 / "barriers.json").read_text())["runs"]}
    lap = lambda s, t: to_m(np.c_[[np.interp(s, sw, cw[:, i]) + t * np.interp(s, sw, lw[:, i]) for i in (0, 1)]].T)
    hard = (
        unary_union([unary_union(DRESS[n]).buffer(0) for n in DRESS if n.startswith(("runoff", "runway", "paint_"))])
        .buffer(0.02)
        .difference(race_all.buffer(0.35))
    )
    shapely.prepare(hard)
    D = []
    for q in shapely.get_parts(unary_union(DRESS["gravel_track"])) if "gravel_track" in DRESS else ():
        for e in shapely.get_parts(shapely.line_merge(q.boundary.intersection(hard.buffer(0.06)))):
            if e.geom_type != "LineString" or not 1.6 < e.length < 14:
                continue
            a, b, c = (np.array(e.interpolate(x, normalized=True).coords[0]) for x in (0.35, 0.65, 0.5))
            t = (b - a) / max(np.linalg.norm(b - a), 1e-6)
            n = np.array([-t[1], t[0]])
            n = n if hard.contains(shapely.Point(c + n * 0.6)) else -n
            if hard.contains(shapely.Point(c + n * 1.2)) and np.hypot(*(c - np.array([-391.0, 377.0]))) > 15:
                D.append((c, n, min(e.length, 5.5)))
    L = MK.places(W_.get, lap, D)
    U_ = lambda *k: unary_union([shapely.union_all(DRESS[n_]) for n_ in k if n_ in DRESS]).buffer(0)
    LE_ = (
        MK.path_edges(
            U_("concrete", "service", "runoff_worn"), ground.buffer(0), shapely.LineString(np.r_[to_m(cw), to_m(cw[:1])]).buffer(58.0)
        )
        + MK.SLAB
    )
    print("  path edges:", len(LE_))
    zone = unary_union([shapely.LineString(MK.smooth(q[1], 3.0)).buffer(q[2] + 2.0) for q, k in L + LE_])
    shapely.prepare(zone)
    G_ = FG.Ground(
        [
            (D_[k][0], D_[k][1])
            for D_, k in _names
            if k in D_ and k not in ("Road_Lines", "Road_Lines_Yellow", "Lake_Water", "Road", "PitLane")
        ],
        zone,
    )
    paths_ = U_("concrete", "service", "runoff_worn")
    shapely.prepare(paths_)
    lift_ = lambda P: G_.at(P, height(P))
    B1, B2 = [
        MK.build(q_, lift_, (lambda P, z_=z_: np.clip(1 - (shapely.distance(z_, shapely.points(P)) - 0.05) / 0.5, 0, 1)))
        for q_, z_ in ((L, hard), (LE_, paths_))
    ]
    V_, UV_, C_ = [np.concatenate([B1[i], B2[i]]) for i in (0, 1, 2)]
    F_ = np.concatenate([B1[3], B2[3] + len(B1[0])])
    ok = C_[:, 3][F_].max(1) > 0.004
    F_ = F_[ok]
    u_, i_ = np.unique(F_.reshape(-1), return_inverse=True)
    m = w.material("Ground_Marks", (1.0, 1.0, 1.0), 0.94, tex=w.texture(MK.picture()), alpha="BLEND")
    w.mats[m]["extras"]["depthOffset"] = -2
    w.tri_mesh("Ground_Marks", np.c_[V_[u_, 0], V_[u_, 2], -V_[u_, 1]], i_.reshape(-1, 3), UV_[u_], m, COL=C_[u_])
    print(f"  Ground_Marks: {len(L)} marks ({len(D)} of dust), {len(u_)} verts {len(F_)} tris, {time.time() - t0:.0f} s")


_marks()


def _patches():
    """rank weeds, straw, mower's lines on the banks (grass_patches.py): soft pictures on the ground's own triangles"""
    import grass_patches as GP_, fringe as FG, time

    t0 = time.time()
    B = _bankfoot().get("T5 to T8")
    L = GP_.foot_t6(B["pts"], B["side"]) if B else []
    if not L:
        return
    zone = unary_union([shapely.Point(q[1]).buffer(0.6 * float(np.hypot(q[2], q[3]))) for q in L])
    shapely.prepare(zone)
    G_ = FG.Ground([(D_[k][0], D_[k][1]) for D_, k in _names if k in D_ and k == "Grass_Placeholder"], zone)
    V_, UV_, C_, F_ = GP_.drape(L, G_)
    m = w.material("Ground_Marks_Grass", (1.0, 1.0, 1.0), 1.0, tex=w.texture(GP_.picture()), alpha="BLEND")
    w.mats[m]["extras"]["depthOffset"] = -1
    w.tri_mesh("Ground_Marks_Grass", np.c_[V_[:, 0], V_[:, 2], -V_[:, 1]], F_, UV_, m, COL=C_)
    print(f"  Ground_Marks_Grass: {len(L)} patches, {len(V_)} verts {len(F_)} tris, {time.time() - t0:.0f} s")


_patches()


# the spectator banks: the same grass, picture and shade as the ground they rise from, their feet flush with it
def _banks():
    import banks as BK_, thin as TH

    n = 0
    for nm_, V_, N_, F_, foot in BK_.meshes():
        F_ = TH.simplify([(V_ - V_.mean(0), F_, N_, True, [(0.05, 0, [0.3] * 3, None)])])[0]
        F_, V_, N_, foot = TH.compact(F_, V_, N_, foot)
        n += len(F_)
        UV_ = np.c_[V_[:, 0], -V_[:, 2]] / GT["grass"]
        green = np.array([0.80, 0.90, 0.76]) if nm_ == "T3T5" else np.array([1.0, 0.97, 0.90])
        w_ = np.clip(foot / 7.0, 0, 1)[:, None]  # the T3-T5 bank is greener and darker (pe_013-032), the others a little more straw
        w.tri_mesh(f"Grass_Bank_{nm_}", V_, F_, UV_, M["grass"], N=N_, COL=ground_var(V_, "grass") * (1 - w_ * (1 - green)))
    print(f"  banks: {n} triangles")


_banks()
import buildings as _BLD

_BLD.canopies(w)  # the umbrella stands' roofs
print(f"  welded {_moved} vertices onto their neighbours' (seams within {WELD * 1000:.0f} mm)")
_WELD_TREE = cKDTree(_P)
# ---- physics surfaces ----
# The game drives on every node tagged extras.surface (TrackColliderQuery: Track_Collider_Road + tagged surfaces; the
# top-most tagged surface at the contact names it). Upstream's builder only sweeps bands round the GP lap (up to 45 m,
# kinds read from the material under them), so the layouts and the pit lane read grass / run-off or had no ground at
# all, and band faces over the GP's edge cut the track short. Here each kind is one hidden, untiled copy of the very
# triangles drawn (so the wheels touch what is seen), the paint going with what it is painted on; physics_post.py then
# drops the builder's lap bands. For the GP lap: the GP road (lines included) is the track; the pit lane and its entry
# link are pit lane; the other layouts' roads and the verge past the white line have full road grip but are off the
# track (run-off, grip 1); side paving is run-off; the rest grass. (A layout's own build tags its own roads as road.)
_pp = np.array(N["roads"]["PIT"]["centre"])
_pl = np.array(N["roads"]["C_PITENTRY_LINK"]["centre"])  # the pit route: link -> (across the inner road) -> pit lane
_proute = mgeom(_LS(np.r_[_pl, _pp[int(np.argmin(np.linalg.norm(_pp - _pl[-1], axis=1))) :]]).buffer(3.3, cap_style=2))
_PE = unary_union([polys["C_PITENTRY_LINK"], polys["PIT"], polys["APRON_PE_CORNER"], _proute]).buffer(0)
_GPp = polys["GP"].buffer(0.05)
_PITp = pit0.buffer(0.05)


def _split(name, *geoms):
    """the triangles of surface `name` by where their middles lie: one (V, F, UV) per geom, then the rest"""
    if name not in TRI:
        return [None] * (len(geoms) + 1)
    V, F, UV = TRI[name]
    c = V[F].mean(1)
    x, y = c[:, 0], -c[:, 2]
    left = np.ones(len(F), bool)
    out = []
    for g in geoms:
        m = left & shapely.contains_xy(g, x, y)
        left &= ~m
        out.append((V, F[m], UV))
    return out + [(V, F[left], UV)]


def _merge(parts):
    parts = [p for p in parts if p is not None and len(p[1])]
    if not parts:
        return None
    Vs, Fs, Us, o = [], [], [], 0
    for V, F, UV in parts:
        used, inv = np.unique(F.reshape(-1), return_inverse=True)
        Vs.append(V[used])
        Us.append(UV[used])
        Fs.append(inv.reshape(-1, 3) + o)
        o += len(used)
    return np.concatenate(Vs), np.concatenate(Fs), np.concatenate(Us)


for k in TRL:
    TRI[k] = _merge([TRI.get(k), TRL[k]])  # physics: one surface of each kind (shared + own)
pw_gp, pw_pit, pw_pe, pw_rest = _split("Road_Lines", _GPp, _PITp, _PE)
py_gp, py_pit, py_pe, py_rest = _split("Road_Lines_Yellow", _GPp, _PITp, _PE)
lay_pe, lay_rest = _split("Road_Layouts", _PE)
# ---- barriers (v2/barriers.py -> out/barrier_lines.json, v2/kit_place.py): the barrier kit on the measured
# barrier lines (walls, debris fences, tyre walls, boards, banners, gates), merged per material; each run also gets an
# invisible collider face (1.5 m, gates closed) tagged collider: wall, so cars meet the barrier that is drawn
import kit_place as KP

_BL = _gv("lines")
(V2 / "out/barrier_lines.json").write_text(json.dumps(_BL))  # always from this build's roads
print(f"  barrier lines: {len(_BL)} runs")


def _fewer(P, flat=0.010, up=0.03):
    """the points a wall's line needs: 1 cm in plan and 3 cm in height at most beside the measured line, no piece climbing over 30 cm (the game takes a piece's lowest and highest point as its height all along)"""
    keep = np.zeros(len(P), bool)
    keep[[0, -1]] = True
    todo = [(0, len(P) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        A, B, q = P[a], P[b], P[a + 1 : b]
        d = (B - A)[[0, 2]]
        L = d @ d
        t = np.clip((q - A)[:, [0, 2]] @ d / L, 0, 1) if L > 1e-9 else np.zeros(len(q))
        off = np.maximum(np.hypot(*((q - A)[:, [0, 2]] - t[:, None] * d).T) / flat, np.abs(q[:, 1] - A[1] - t * (B[1] - A[1])) / up)
        k = int(off.argmax()) if off.max() > 1 else (b - a) // 2 - 1
        if off[k] > 1 or abs(B[1] - A[1]) > 0.3:
            keep[a + 1 + k] = True
            todo += [(a, a + 1 + k), (a + 1 + k, b)]
    return P[keep]


# one piece for all of them: the game cuts every wall collider into the same line pieces anyway, and 450 single ones cost 0.3 MB
_VC, _FC, _oc, _nc = [], [], 0, 0
for _P in KP.emit(w):
    _P = np.asarray(_P, float)
    _nc += len(_P)
    _P = _fewer(_P)
    _n = len(_P)
    _i = np.arange(_n - 1)
    _VC.append(np.r_[_P + [0, -0.10, 0], _P + [0, 1.50, 0]])
    _FC.append(_oc + np.r_[np.c_[_i, _n + _i, _n + _i + 1], np.c_[_i, _n + _i + 1, _i + 1]])
    _oc += 2 * _n
w.tri_mesh(
    "Barrier_Collider_0", np.concatenate(_VC), np.concatenate(_FC), np.zeros((_oc, 2)), None, extras={"collider": "wall", "hidden": True}
)
print(f"  wall colliders: {_nc} -> {_oc // 2} points in one piece")
PHYS = (
    ("Road_Track", [TRI.get("Road"), pw_gp, py_gp], {"surface": "road", "grip": 1}),
    (
        "Phys_PitLane",
        [TRI.get("PitLane"), *(TRI.get(k_) for k_ in PIT_NAMES.values()), pw_pit, py_pit, lay_pe, pw_pe, py_pe],
        {"surface": "pitlane"},
    ),
    ("Phys_Layouts", [lay_rest, pw_rest, py_rest], {"surface": "runoff", "grip": 1}),
    ("Phys_Verge", [TRI.get("Road_Verge")], {"surface": "runoff", "grip": 1}),
    (
        "Phys_Side",
        [TRI.get("Runoff_Side_Concrete"), TRI.get("Runoff_Side_Asphalt")]
        + [TRI.get(DRESS_MAT[k][0]) for k in DRESS_MAT if k not in ("gravel", "gravel_track", "gravel_worn", "_thin", "lawn")]
        + [TRI[k] for k in TRI if k.startswith("Paint_Runoff_Art_")],
        {"surface": "runoff"},
    ),
    (
        "Phys_Gravel",
        [TRI.get(DRESS_MAT["gravel"][0]), TRI.get(DRESS_MAT["gravel_track"][0]), TRI.get(DRESS_MAT["gravel_worn"][0])]
        + ([TRI.get(DRESS_MAT["_thin"][0])] if "_thin" in DRESS_MAT else []),
        {"surface": "gravel"},
    ),
    ("Phys_Grass", [TRI.get("Grass_Placeholder"), TRI.get("Grass_Lawn")], {"surface": "grass", "uvScaleM": 5}),
)
if LY is not None:
    # a layout: its own lap's paving is the track (GP stretches and its connectors, lines included), its pit route is pit
    # lane, every other race road (the GP's unused stretches, the other layouts) has full grip but is off the track
    _RR = mgeom(LY.region).buffer(0.05)
    _PR = mgeom(LY.pit_region).buffer(0.05) if not LY.pit_region.is_empty else Polygon()
    _parts = {"road": [], "pit": [], "rest": []}
    for _nm in (
        "Road",
        "Road_Layouts",
        "Road_Lines",
        "Road_Lines_Yellow",
        "PitLane",
        *PIT_NAMES.values(),
    ):  # the lap's own road first (where it crosses the pit lane)
        _road, _pit, _rest = _split(_nm, _RR, _PR)
        _parts["road"].append(_road)
        _parts["pit"].append(_pit)
        (_parts["pit"] if _nm.startswith("PitLane") else _parts["rest"]).append(_rest)
    PHYS = (
        ("Road_Track", _parts["road"], {"surface": "road", "grip": 1}),
        ("Phys_PitLane", _parts["pit"], {"surface": "pitlane"}),
        ("Phys_Layouts", _parts["rest"], {"surface": "runoff", "grip": 1}),
    ) + tuple(PHYS[3:])


def _thin_phys(R):
    """(under 30 MB) what the wheels feel beside the track, without the borders between paints, pavings and lines: only the kinds the
    game tells apart (paved, gravel, grass) stay separate. Within 6 m of a lap every edge point stays; 4 mm to 15 m out, 2 cm to 45 m, then coarser. The road itself is untouched."""
    import thin as TH

    names = [n for n in R if n != "Road_Track"]
    n0 = sum(len(R[n][1]) for n in names)
    VV, FF, EE, rng, o = [], [], [], [], 0
    lt = cKDTree(shapely.get_coordinates(shapely.segmentize(unary_union([road, mgeom(venue_laps())]).boundary, 2.0)))
    for n in names:
        V, F, U = R[n]
        ripple = n in ("Phys_Gravel", "Phys_Grass")
        K = np.c_[np.round(V, 4), np.round(U, 3) if ripple else np.zeros((len(V), 0))]
        _, i, inv = np.unique(K, axis=0, return_index=True, return_inverse=True)
        V, U, F = V[i], U[i], inv.reshape(-1)[F]
        F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
        e = np.sort(np.r_[F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]], 1)
        _, i, c = np.unique(e[:, 0].astype(np.int64) * len(V) + e[:, 1], return_index=True, return_counts=True)
        edge = np.zeros(len(V), bool)
        edge[e[i[c == 1]].reshape(-1)] = True
        R[n] = (V, F, U)
        VV.append(V)
        FF.append(F + o)
        EE.append(edge)
        rng.append((o, o + len(V)))
        o += len(V)
    V, F, edge = np.concatenate(VV), np.concatenate(FF), np.concatenate(EE)
    d = lt.query(np.c_[V[:, 0], -V[:, 2]], distance_upper_bound=140.0)[0]
    _, inv = np.unique(np.round(V[:, [0, 2]], 4), axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    hi, lo = np.full(inv.max() + 1, -1e9), np.full(inv.max() + 1, 1e9)
    np.maximum.at(hi, inv, V[:, 1])
    np.minimum.at(lo, inv, V[:, 1])
    step = ((hi - lo) > 1e-6)[inv]
    step &= d < 45.0
    pit_ = np.concatenate([np.full(b_ - a_, n == "Phys_PitLane") for n, (a_, b_) in zip(names, rng)])
    lock = [
        np.bincount(inv, q)[inv] > 0
        for q in (step | (edge & (d < 6.0)), step | pit_ | (d < 15.0), step | pit_ | (d < 45.0), pit_ | (d < 140.0))
    ]  # the pit lane: 3 mm, no more
    # heights count four times as much as the outline's place, and twice over: 474 000 -> about 230 000 triangles, the height within 3 mm up to 15 m from the lap, 2 cm up to 45 m
    F2 = TH.simplify(
        [
            (
                (V - V.mean(0)) * np.array([1.0, 4.0, 1.0]),
                F,
                None,
                False,
                [(e_, 0, [], l_) for _ in range(2) for e_, l_ in zip((0.012, 0.10, 0.32, 1.4), lock)],
            )
        ]
    )[0]
    for n, (a, b) in zip(names, rng):
        f = F2[(F2[:, 0] >= a) & (F2[:, 0] < b)] - a
        assert len(f) and f.min() >= 0 and f.max() < b - a
        f, v, u = TH.compact(f, R[n][0], R[n][2])
        R[n] = (v, f, u)
    print(f"  physics beside the track thinned: {n0} -> {len(F2)} triangles")


_PR_ = {name: r for name, parts, tag in PHYS if (r := _merge(parts)) is not None}
_thin_phys(_PR_)
for name, parts, tag in PHYS:
    r = _PR_.get(name)
    if r is None:
        continue
    w.tri_mesh(name, *r, None, extras={**tag, "hidden": True})
    print(f"  {name:22s} {len(r[0]):8d} verts {len(r[1]):8d} tris  {tag}")
UPASS.road(w, PLAIN, tile=9.0)
STAT.physics(w)


# where paved ground lies under grass, the game stands a car on the paving, however deep: over the two tunnels the grass is given once more as fallback ground, or a car running wide there falls through
def _over_tunnels(name, tag):
    V, F, U = _PR_[name]
    q = V[F]
    k = np.where(shapely.intersects(shapely.polygons(np.stack([q[..., 0], -q[..., 2]], -1)), UPASS.roof()))[0]
    if len(k):
        v, i = np.unique(F[k], return_inverse=True)
        w.tri_mesh(f"{name}_Over", V[v], i.reshape(-1, 3), U[v], None, extras={**tag, "fallbackGround": True, "hidden": True})
        print(f"  {name} over the tunnels: {len(k)} tris")


_over_tunnels("Phys_Grass", next(t for n, _, t in PHYS if n == "Phys_Grass"))
# ... and the retaining walls in the banks stop a car (nothing solid stood in them)
import banks as _BK

for _m in _BK.mounds():
    if not _m.get("ledge"):
        continue
    _P, _zt, _h, _, _ = _BK.ledge(_m)
    _on = np.r_[False, _h > 0.45, False]
    _e = np.flatnonzero(_on[1:] != _on[:-1])
    for _j, (_a, _b) in enumerate(zip(_e[::2], _e[1::2])):
        if _b - _a < 2:
            continue
        _q, _t, _f = _P[_a:_b], _zt[_a:_b] + 0.05, _zt[_a:_b] - _h[_a:_b] - 0.3
        _n = len(_q)
        _i = np.arange(_n - 1)
        w.tri_mesh(
            f"Barrier_Collider_L{_m['name']}{_j}",
            np.r_[np.c_[_q[:, 0], _f, -_q[:, 1]], np.c_[_q[:, 0], _t, -_q[:, 1]]],
            np.r_[np.c_[_i, _n + _i, _n + _i + 1], np.c_[_i, _n + _i + 1, _i + 1]],
            np.zeros((2 * _n, 2)),
            None,
            extras={"collider": "wall", "hidden": True},
        )
# the kerb kit (own design after the precast kerbs at Shanghai and other FIA circuits): cast concrete, painted,
# a cross-section per kind, all within LibreCorsa's tuned kerb height (track-surfaces.ts KERB_PROFILE_Z peaks at 32 mm,
# which drives the physics of every kerb):
#   apex - the raised kerb on the inside of a bend: a 10 % bevel up from the road, a rounded crown at 32 mm, the outer
#          edge rounded down; transverse ribs in its texture (kerb_apex_*);
#   exit - the flat slab on the outside / straights: 12 mm proud, 6 % bevels both sides.
# Both have a skirt buried 0.15 m into the ground on each side (no gap or floating at any height), and the ends ramp
# the height up over 0.6 m (bevelled ends, no step to clip).
KPROF = {
    "apex": (np.array([0.0, 0.10, 0.30, 0.55, 0.80, 0.92, 1.0]), np.array([0.0, 0.014, 0.027, 0.032, 0.029, 0.018, 0.0])),
    "exit": (np.array([0.0, 0.06, 0.94, 1.0]), np.array([0.0, 0.012, 0.012, 0.0])),
}
# what the eye sees (real kerbs read 3D; physics stays on the profiles above): a separate visual kerb,
# 'Deco_Kerb*' (not a surface name: drawn, never driven on), sitting 2-8 mm above the physics kerb everywhere: a 6 mm lip
# at the road, the crown up to 40 mm on the apex kerb (20 mm on the exit slab), the outer edge rounded down to a 12-14 mm
# outer face; each precast block crowned (8 % lower at its joints); stations every 0.4 m.
# ("a + b") the apex kerb drawn after the FIA kerb types (drawing standard 2024: Type 1 'Vallelunga'
# rising to 5 cm at the rear / Type 3 bevelled with a flat rear 5 cm up): a progressive rise to a flat raised rear at
# 45 mm, kept within 1.2 cm of the game's one kerb physics profile (track-surfaces.ts KERB_PROFILE_Z) over the inner
# 60 % where the wheels ride, at most 2.6 cm at the very back. Exit kerbs unchanged (closest to the physics).
VPROF = {
    "apex": (
        np.array([0.0, 0.06, 0.25, 0.45, 0.65, 0.80, 0.92, 0.97, 1.0]),
        np.array([0.006, 0.014, 0.028, 0.037, 0.042, 0.045, 0.045, 0.038, 0.026]),
    ),
    "exit": (np.array([0.0, 0.06, 0.50, 0.94, 1.0]), np.array([0.006, 0.016, 0.020, 0.018, 0.012])),
}
SKIRT = 0.15
ENDRAMP = 0.6
VSTEP = 0.4
# the kerb materials: paint over the CC0 concrete_floor_01 scan, one tile = one red + one white block
KMAT = {}
for kind, pfx in (("exit", "kerb_"), ("apex", "kerb_apex_")):
    KT = {k: w.texture((V2 / "parts/ground" / f"{pfx}{k}.png").read_bytes()) for k in ("color", "normal", "orm")}
    KMAT[kind] = w.material(
        "Kerb" if kind == "exit" else "Kerb_Apex", (1.0, 1.0, 1.0), 1.0, tex=KT["color"], normal=KT["normal"], orm=KT["orm"]
    )


def _worn_png(path):
    """the exit kerb's paint with its red bleached to a pale pink (kerbs_extra.json "worn": the moto road before T6, pe_034-040)"""
    from PIL import Image

    a = np.asarray(Image.open(path).convert("RGB"), np.float32) / 255.0
    red = np.clip((a[..., 0] - a[..., 1]) / 0.65, 0, 1)[..., None]
    a = a * (1 - red) + (np.array([0.80, 0.62, 0.60]) * (a[..., :1] / 0.79)) * red
    b = io.BytesIO()
    Image.fromarray((a.clip(0, 1) * 255).round().astype(np.uint8)).save(b, "PNG", optimize=True)
    return b.getvalue()


_wt = {k: w.texture((V2 / "parts/ground" / f"kerb_{k}.png").read_bytes()) for k in ("normal", "orm")}
KMAT["worn"] = w.material(
    "Kerb_Worn", (1.0, 1.0, 1.0), 1.0, tex=w.texture(_worn_png(V2 / "parts/ground/kerb_color.png")), normal=_wt["normal"], orm=_wt["orm"]
)
_PH = [0.0]  # where along the red / white pair this kerb starts (m)


def _strip(store, I, O, arc, blk, fx, zfun):
    Vs, Fs, UVs = store
    n0 = sum(len(v) for v in Vs)
    nx = len(fx)
    m = nx + 2
    f0, v0 = len(Fs), n0
    PA = I[:, None, :] + (O - I)[:, None, :] * fx[None, :, None]
    GA = height(PA.reshape(-1, 2)).reshape(len(I), nx)
    for q in range(len(I)):
        P = PA[q]
        g = GA[q]
        z = g + zfun(q)
        Pz = np.r_[[P[0]], P, [P[-1]]]
        zz = np.r_[g[0] - SKIRT, z, g[-1] - SKIRT]  # skirts: straight down at both edges
        Vs.append(np.c_[Pz[:, 0], zz, -Pz[:, 1]])
        UVs.append(
            np.c_[np.full(m, ((arc[q] if _WP[0] is None else np.interp(arc[q], *_WP[0])) + _PH[0]) / (2 * blk)), np.r_[0.0, fx, 1.0]]
        )
        if q:
            for k in range(m - 1):
                a0, a1, b0, b1 = n0 - m + k, n0 - m + k + 1, n0 + k, n0 + k + 1
                Fs.append([a0, b0, a1])
                Fs.append([a1, b0, b1])
        n0 += m
    # the strip's sides turn with its top: on one side of the road they looked inwards, one saw through a kerb's edge
    if len(Fs) > f0:
        V = np.concatenate(Vs[-len(I) :])
        F = np.array(Fs[f0:]) - v0
        up = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])[:, 1].sum()
        if up < 0:
            Fs[f0:] = [[f[0], f[2], f[1]] for f in Fs[f0:]]


def _dense(A, arc, step):  # re-station a kerb (working frame) every `step` m
    u = np.arange(0, arc[-1] + 1e-6, step)
    u[-1] = arc[-1]
    return np.c_[np.interp(u, arc, A[:, 0]), np.interp(u, arc, A[:, 1])], u


_LYR = LY.region if LY is not None else None
PHX = ([], [], [])
PHYS = {"exit": ([], [], []), "apex": ([], [], [])}
VIS = {"exit": ([], [], []), "apex": ([], [], []), "worn": ([], [], [])}
PHYS_L = {"exit": ([], [], []), "apex": ([], [], [])}
VIS_L = {"exit": ([], [], []), "apex": ([], [], [])}  # this layout's own kerbs
KERB_BLUE = ()
BLUE = ([], [], [])  # no blue stripe in 2024 (walk 300-990): only the dark joint
KERB_BLUE_AT = {
    "K09": (0.0, 125.0),
    "K19": (6.0, 1e9),
}  # the blue stripe runs from here to here, metres along the kerb (pe_064: s 1739; pf_043: s 2707)
KERB_WHITE = {"K19": 0.12}
WLINE = ([], [], [])  # the white line is twice as wide here: its outer half lies on the kerb's inner edge (pf_044-046)
KERB_PALE = {"K33": 0.18}
PALE = ([], [], [])  # (ph_061-067) a pale concrete channel first, then the blue stripe, then the blocks
GAP, GAP_L = ([], [], []), ([], [], [])
GAP_W = {"apex": 0.045, "exit": 0.04}
JOINT = {
    "K01": 0.05,
    "K02": 0.05,
    "K05": 0.04,
    "K06": 0.05,
    "K07": 0.07,
    "K08": 0.12,
    "K10": 0.05,
    "K11": 0.11,
    "K13": 0.11,
    "K15": 0.18,
    "K18": 0.09,
    "K20": 0.05,
    "K21": 0.04,
    "K22": 0.10,
    "K23": 0.12,
    "K26": 0.04,
    "K27": 0.04,
    "K28": 0.15,
    "K30": 0.10,
    "K32": 0.22,
    "K34": 0.06,
    "K35": 0.04,
}  # the dark joint, metres (wide in the hairpins: pd_035, pd_045, pe_049, pf_041)
_WP = [None]  # a kerb whose last block is longer than the rest (K03: "end_len")
for kid, inn, out, arc, kind, blk in KERBS:
    _r = KRUN.get(kid.split(".")[0].split("+")[0], {})
    _el, _sl, _L = (
        _r.get("end_len"),
        _r.get("start_len"),
        float(arc[-1]),
    )  # a first / last block longer than the rest ("start_len", K06, K34)
    if _el or _sl:
        _mid = _L - (_el or 0) - (_sl or 0)
        _k = bool(_el) + bool(_sl)
        _n = max(1, round(_mid / blk))
        if _r.get("start_col") and _r.get("end_col") and (_n + _k) % 2 != (_r["start_col"] == _r["end_col"]):
            _n += 1 if _mid / blk > _n else -1
        if _r.get("start_col") and _r.get("end_col"):
            blk = _mid / _n
        _x = [0.0] + ([_sl] if _sl else []) + [_L - (_el or 0)] + ([_L] if _el else [])
        _y = [0.0] + ([blk] if _sl else [])
        _y += [_y[-1] + _mid]
        _y += [_y[-1] + blk] if _el else []
        _WP[0] = (_x, _y)
        blk, _PH[0] = kerbs3d.phase(_r, blk, _y[-1])
    else:
        _WP[0] = None
        blk, _PH[0] = kerbs3d.phase(_r, blk, _L)
    I, O = to_m(inn), to_m(out)
    fx, fz = KPROF[kind]
    ramp = np.clip(np.minimum(arc, arc[-1] - arc) / ENDRAMP, 0, 1)
    ramp = ramp * ramp * (3 - 2 * ramp)
    PHYS_, VIS_ = (PHYS_L, VIS_L) if kid in KLOCAL else (PHYS, VIS)
    _strip(PHYS_[kind], I, O, arc, blk, fx, lambda q: fz * ramp[q])
    if (
        kid.startswith("X") if LY is None else _LYR.distance(_Poly(np.r_[inn, out[::-1]]).buffer(0)) > 3.0
    ):  # a kerb the builder does not make physics for
        _strip(PHX, I, O, arc, blk, fx, lambda q: fz * ramp[q])  # (GP: the layouts' kerbs; a layout: every kerb away from its lap)
    vx, vz = VPROF[kind]
    _vs = 0.2 if np.median(np.diff(arc)) < 0.6 else VSTEP
    Iv, av = _dense(I, arc, _vs)
    Ov, _ = _dense(O, arc, _vs)
    rv = np.clip(np.minimum(av, av[-1] - av) / ENDRAMP, 0, 1)
    rv = rv * rv * (3 - 2 * rv)
    _ub = ((av if _WP[0] is None else np.interp(av, *_WP[0])) + _PH[0]) / blk
    crown = 0.92 + 0.08 * np.sin(np.pi * (_ub % 1.0))  # the humps sit on the painted blocks
    phys_at = np.interp(vx, fx, fz)

    def vz_at(q, vz=vz, phys_at=phys_at):
        top = vz * crown[q]
        ph = phys_at * rv[q]
        return ph + 0.003 + (top - phys_at - 0.003) * rv[q]

    _k0 = kid.split(".")[0]
    _blue = _k0 in KERB_BLUE  # (K33.1: a piece of K33)
    if _blue or kid[0] == "K":
        # the kerb's inner edge, before the blocks: a dark joint (every kerb has its own width, the 2026 onboard), or on
        # the exit kerbs a light blue stripe (pe_060, pf_034, pf_046, ph_034), behind a pale channel at T16 and a second white line at T10
        J_ = GAP_L if kid in KLOCAL else GAP
        w0 = KERB_PALE.get(_k0, KERB_WHITE.get(_k0, 0.0))
        w_ = (
            w0 + 0.15 if _blue else min(JOINT.get(_k0, GAP_W[kind]), 0.05)
        )  # the walk shows no more than a finger-wide dark line behind the white one, lap-wide
        wd = np.linalg.norm(Ov - Iv, axis=1)
        f = np.minimum(w_ / np.maximum(wd, 0.3), 0.45)
        fm = float(np.median(f))
        wm = float(np.median(wd))
        I0 = Iv - (Ov - Iv) / np.maximum(wd, 0.3)[:, None] * 0.02
        n_ = len(av) - 1
        qa, qb = KERB_BLUE_AT.get(_k0, (0.0, 1e9))
        qa, qb = (min(int(np.searchsorted(av, v)), n_) for v in (qa, qb))

        def stripe(
            store, c0, c1, q0, q1
        ):  # the stripe between the fractions c0 and c1 of the joint, stations q0 to q1; every profile point, or the kerb below shows through
            if q1 - q0 < 1:
                return
            g0, g1 = c0 * fm, c1 * fm
            A = I0 if c0 == 0 else Iv + (Ov - Iv) * (f * c0)[:, None]
            B_ = Iv + (Ov - Iv) * (f * c1)[:, None]
            x = np.r_[g0, vx[(vx > g0 + 0.005) & (vx < g1 - 0.005)], g1]
            e = 0.02 if c0 == 0 else 0.0
            if c0 == 0:
                fr_ = np.r_[0.0, (e + x * wm) / (e + g1 * wm)]
                x = np.r_[0.0, x]
            else:
                fr_ = (x - g0) / (g1 - g0)
            _strip(store, A[q0 : q1 + 1], B_[q0 : q1 + 1], av[q0 : q1 + 1], blk, fr_, lambda q: np.interp(x, vx, vz_at(q + q0)) + 0.002)

        if _blue:
            c = w0 / w_
            if c:
                stripe(PALE if _k0 in KERB_PALE else WLINE, 0.0, c, 0, n_)
            stripe(J_, c, 1.0, 0, qa)
            stripe(BLUE, c, 1.0, qa, qb)
            stripe(J_, c, 1.0, qb, n_)
        else:
            stripe(J_, 0.0, 1.0, 0, n_)
        M_ = Iv + (Ov - Iv) * f[:, None]
        vr = np.r_[fm, vx[vx > fm + 0.02]]
        fr = (vr - fm) / (1 - fm)
        _strip(VIS_[kind], M_, Ov, av, blk, fr, lambda q: np.interp(vr, vx, vz_at(q)))
        continue
    _strip(VIS_[kind], Iv, Ov, av, blk, vx, vz_at)


def _emit(name, store, mat):
    Vs, Fs, UVs = store
    if not Vs:
        return
    V = np.concatenate(Vs)
    F = np.array(Fs)
    UVc = np.concatenate(UVs)
    a_, b_, c_ = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    nrm = np.cross(b_ - a_, c_ - a_)
    top = np.abs(nrm[:, 1]) > 0.3 * np.linalg.norm(nrm, axis=1)
    flip = top & (nrm[:, 1] < 0)
    F[flip] = F[flip][:, [0, 2, 1]]
    w.tri_mesh(name, V, F, UVc, mat)
    print(f"  {name:22s} {len(V):8d} verts {len(F):8d} tris")


_mgap = w.material("Kerb_Gap", _lin("#26272A"), 0.95)
_emit("Kerb", PHYS["exit"], KMAT["exit"])
_emit("Kerb_Apex", PHYS["apex"], KMAT["apex"])
_emit("Deco_Kerb_Pale", PALE, PLAIN["concrete"])
_emit("Deco_Kerb_White", WLINE, M["paint"])
_emit("Deco_Kerb_Blue", BLUE, w.material("Kerb_Blue", _lin("#2FA3CF"), 0.7))
_emit("Deco_Kerb_Gap", GAP, _mgap)
_emit("Deco_Kerb_Gap_L", GAP_L, _mgap)
_emit("Deco_Kerb", VIS["exit"], KMAT["exit"])
_emit("Deco_Kerb_Apex", VIS["apex"], KMAT["apex"])
_emit("Deco_Kerb_Worn", VIS["worn"], KMAT["worn"])
_emit("Kerb_L", PHYS_L["exit"], KMAT["exit"])
_emit("Kerb_Apex_L", PHYS_L["apex"], KMAT["apex"])
_emit("Deco_Kerb_L", VIS_L["exit"], KMAT["exit"])
_emit("Deco_Kerb_Apex_L", VIS_L["apex"], KMAT["apex"])
# the raised red humps behind the inside kerbs at T10, T11 and T16 (v2/humps.py): drawn as they are, and the same shape to drive on
import humps as HP

_hm = w.material("Kerb_Hump", tuple(min(1.0, c / 0.84) for c in _lin(BK.PAINT["red"])), 1.0, tex=_PT["color"])
MAT_TILE[_hm] = (GT["paint"], "paint")
_HV, _HF, _HN = [], [], []
_hr = unary_union([wkt.loads(v["poly"]) for k_, v in N["roads"].items() if k_ != "GP"]).buffer(0)
for _i, _I, _O, _h, _m in HP.build(N, KERBS, _hr):
    _v, _f, _n = HP.mesh(_I, _O, _h, _m, to_m, height)
    _HF.append(_f + sum(len(x) for x in _HV))
    _HV.append(_v)
    _HN.append(_n)
    for _t in _f:
        PHX[1].append((_t + sum(len(x) for x in PHX[0])).tolist())
    PHX[0].append(_v)
    PHX[2].append(np.c_[_v[:, 0], -_v[:, 2]])
if _HV:
    _v = np.concatenate(_HV)
    _t = MAT_TILE.get(_hm)
    w.tri_mesh(
        "Deco_Kerb_Hump",
        _v,
        np.concatenate(_HF),
        np.c_[_v[:, 0], -_v[:, 2]] / (_t[0] if _t else 1.0),
        _hm,
        N=np.concatenate(_HN),
        COL=ground_var(_v, _t[1]) if _t else None,
    )
# the layouts' kerbs as physics too (upstream's builder makes Track_Surface_Kerb only from kerbs within
# ~5 m of the GP lap, so XM2, XI1, XI2, XW1 had no ground at all): a hidden copy of the same kerb triangles
if PHX[0]:
    _V = np.concatenate(PHX[0])
    _F = np.array(PHX[1])
    _a, _b, _c = _V[_F[:, 0]], _V[_F[:, 1]], _V[_F[:, 2]]
    _n = np.cross(_b - _a, _c - _a)
    _top = np.abs(_n[:, 1]) > 0.3 * np.linalg.norm(_n, axis=1)
    _fl = _top & (_n[:, 1] < 0)
    _F[_fl] = _F[_fl][:, [0, 2, 1]]
    w.tri_mesh("Phys_Kerb_Layouts", _V, _F, np.concatenate(PHX[2]), None, extras={"surface": "kerb", "uvScaleM": 2, "hidden": True})
    print(f"  {'Phys_Kerb_Layouts':22s} {len(_V):8d} verts {len(_F):8d} tris")
# helpers
LAPC = GC if LY is None else to_m(LY.C)  # the lap (true metres): the GP, or the layout's
lapt = gt if LY is None else (lambda T: T / np.linalg.norm(T, axis=1, keepdims=True))(np.gradient(LAPC, axis=0))
laps = gs if LY is None else np.r_[0, np.cumsum(np.linalg.norm(np.diff(LAPC, axis=0), axis=1))]
cl = LAPC[::2]
w.line_mesh("Track_Centreline", np.c_[cl[:, 0], height(cl) + 0.5, -cl[:, 1]], True)
if LY is None or LY.pit_entry is not None:  # East layouts: no pit lane on the lap
    _pit = np.array(N["roads"]["PIT"]["centre"])
    _lk = np.array(N["roads"]["C_PITENTRY_LINK"]["centre"])  # the entry is the link road before T16
    pc = to_m(np.r_[_lk, _pit[int(np.argmin(np.linalg.norm(_pit - _lk[-1], axis=1))) + 1 :]]) if LY is None else to_m(LY.pit_entry)

    # the lane runs ON the lap for 150 m before it leaves and after it rejoins (as upstream's exported lanes do), so its
    # ends project onto the right part of the lap (the T15-T16 leg runs beside the back straight)
    def join_station(q, d):
        """the GP station nearest q whose heading agrees with d (the back straight runs beside the T15-T16 leg)"""
        ok = (lapt @ (d / np.linalg.norm(d))) > np.cos(np.radians(35))
        dist = np.linalg.norm(LAPC - q, axis=1)
        dist[~ok] = np.inf
        return int(np.argmin(dist))

    i0 = join_station(pc[0], pc[5] - pc[0])
    i1 = join_station(pc[-1], pc[-1] - pc[-6])
    pre = LAPC[[(i0 - k) % len(LAPC) for k in range(150, 0, -1)]]
    post = LAPC[[(i1 + k) % len(LAPC) for k in range(1, 151)]]
    print(f"  pit lane joins the lap at s {laps[i0]:.0f} and {laps[i1]:.0f}")
    pc = np.r_[pre, pc, post][::2]
    w.line_mesh("Track_PitLane", np.c_[pc[:, 0], height(pc) + 0.5, -pc[:, 1]], False)
# the lap is timed on the painted finish line (190 m before the start line), not where the centre line happens to begin
_k0 = (
    int(
        np.argmin(
            np.linalg.norm(
                LAPC
                - to_m(MKG.at(N["roads"]["GP"]["centre"], [(next(a["s"] for a in MKG.SPEC["across"] if a["id"] == "control"), 0.0)]))[0],
                axis=1,
            )
        )
    )
    if LY is None or LY.on_control_line
    else 0
)
d = LAPC[(_k0 + 3) % len(LAPC)] - LAPC[_k0]
d /= np.linalg.norm(d)
fwd = np.array([d[0], 0.0, -d[1]])  # travel direction in glTF
ax = np.cross([0.0, 1.0, 0.0], fwd)
ax /= np.linalg.norm(ax)
q = np.r_[ax * np.sin(np.pi / 4), np.cos(np.pi / 4)]  # rotate local +Y onto fwd
w.empty("Track_Start", [LAPC[_k0, 0], float(height(LAPC[_k0 : _k0 + 1])[0]) + 0.5, -LAPC[_k0, 1]], q)
w.write(OUT)
print("written", OUT, f"{len(w.bin) / 1e6:.1f} MB; GP centre lap {LAP:.1f} m (true metres)")
idx = next((e for e in json.loads((SH.parents[1] / "public/tracks/index.json").read_text()) if e["id"] == "shanghai"), {})
cfg = {
    "name": "Shanghai International Circuit",
    "layout": "Grand Prix layout",
    "country": "China",
    "city": "Shanghai",
    "baseAltitudeM": 4,
    "pitboxes": 33,
    "description": "Clockwise 5.45 km Grand Prix circuit with 16 corners: the tightening spiral of Turns 1 and 2, and a 1.2 km back straight into the Turn 14 hairpin.",
    "cornerKerbs": False,
    "scanKerbs": True,
    "credit": idx.get("credit"),
}
if LY is not None:
    cfg.update(layout=LY.spec["layout"], description=LY.spec["description"])


# no barrier is modelled yet, so upstream's builder stands a collider wall at its cap (45 m) on straights; where the lap
# passes within that of another part of itself (the T1-T3 snail, the T14 hairpin) the wall stood across the other leg:
# an invisible barrier. Those stretches get no wall
# collider (upstream's 'openWallsAt'), both sides, padded 25 m (the builder's s runs on its own resampled line).
def _open_walls(cap=45.0, near=15.0, pad=25.0):
    from scipy.spatial import cKDTree

    Cg = np.array(N["roads"]["GP"]["centre"]) if LY is None else LY.C
    Sg = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Cg, axis=0), axis=1))]
    Lg = Sg[-1]
    tg = np.gradient(Cg, axis=0)
    tg /= np.linalg.norm(tg, axis=1, keepdims=True)
    ng = np.stack([-tg[:, 1], tg[:, 0]], 1)
    tree = cKDTree(Cg)
    hit = np.zeros(len(Cg), bool)
    for sgn in (1.0, -1.0):
        for dd in np.arange(10.0, cap + 0.1, 2.5):
            Q = Cg + ng * sgn * dd
            dist, j = tree.query(Q)
            far = np.abs(((Sg[j] - Sg + Lg / 2) % Lg) - Lg / 2) > 120.0  # another part of the lap, not this stretch
            hit |= (dist < near) & far
    # the wall also opens, on its side, wherever any paving other than this lap's own track lies where the wall
    # would stand (36-48 m out): a service road, the side paving, another layout's road or the pit lane. Until the
    # barriers are modelled (they will set the walls), nothing there is a wall.
    import shapely

    own = wkt.loads(N["roads"]["GP"]["poly"]) if LY is None else LY.region
    paving = (
        unary_union([wkt.loads(N["network"])] + [wkt.loads(v["poly"]) for v in N["roads"].values()]).buffer(0).difference(own.buffer(1.0))
    )
    shapely.prepare(paving)
    side_hit = {"L": hit.copy(), "R": hit.copy()}
    side_cnt = {}
    for sd, sgn in (("L", 1.0), ("R", -1.0)):
        cnt = np.zeros(len(Cg))
        for dd in np.arange(36.0, 48.1, 1.5):
            Q = Cg + ng * sgn * dd
            on = shapely.contains_xy(paving, Q[:, 0], Q[:, 1])
            side_hit[sd] |= on
            cnt += on
        side_cnt[sd] = cnt
    # where our own barriers stand (v2/barriers.json, with their colliders) they are the wall: the builder's
    # cap wall opens on that side (it stood at 45 m in T1's outer run-off, inside the drawn fence 85-95 m out)
    try:
        from frame import MM as _MM, MC as _MC

        _Mi = np.linalg.inv(_MM)
        for r in json.loads((V2 / "out/barrier_lines.json").read_text()):
            Pw = (np.array([[x, -z] for x, _, z in r["pts"]]) - _MC) @ _Mi.T
            d_, j_ = tree.query(Pw)
            sg_ = np.sign(np.einsum("ij,ij->i", Pw - Cg[j_], ng[j_]))
            ok = d_ < 150
            for sd, sv in (("L", 1.0), ("R", -1.0)):
                jj = j_[ok & (sg_ == sv)]
                if len(jj) < 3:
                    continue
                ds_ = np.abs(((Sg[jj][:, None] - Sg[jj][None, :] + Lg / 2) % Lg) - Lg / 2).max()  # the run's span along the lap
                a = jj[np.argmin([((Sg[q] - Sg[jj[0]] + Lg / 2) % Lg) for q in jj])]
                span = int(ds_ / (Lg / len(Cg))) + 1
                idx = [(a + q) % len(Cg) for q in range(span + 1)]
                side_hit[sd][idx] = True
    except FileNotFoundError:
        pass
    out = []
    for sd in ("L", "R"):
        # a side open all the way round (East 2, 1.2 km among the other roads) leaves the builder no wall to build (it
        # needs one): 10 m of wall stays where the least paving lies near it
        ds = Lg / len(Cg)
        padn = int(pad / ds)
        h0 = side_hit[sd]
        opened = np.convolve(np.r_[h0[-padn:], h0, h0[:padn]].astype(float), np.ones(2 * padn + 1), "valid").astype(bool)
        run, best = 0, 0
        for v in np.r_[~opened, ~opened]:
            run = run + 1 if v else 0
            best = max(best, run)
        if True:
            # with our barriers round the whole lap a side can be open all round, and upstream's builder also
            # opens its own wall in every tight corner: it then has no wall left and fails (it needs one). Always keep
            # ~70 m of it on a straight with no paving 36-48 m out: it stands behind our wall there, out of reach.
            kn = int(60.0 / ds)
            half = padn + kn  # the stretches are padded by `pad` again below
            kc = np.abs(np.gradient(np.unwrap(np.arctan2(tg[:, 1], tg[:, 0])))) / ds
            cnt = side_cnt[sd] + 100 * hit + 1000 * (kc > 1 / 300.0)
            j = int(np.argmin(np.convolve(np.r_[cnt[-half:], cnt, cnt[:half]], np.ones(2 * half + 1), "valid")))
            keep = np.zeros(len(Cg), bool)
            keep[[(j + q) % len(Cg) for q in range(-half, half + 1)]] = True
            if not (~h0 & keep).all() or best * ds < 25.0:
                side_hit[sd] = h0 & ~keep
                print(f"  walls: side {sd}: the builder's own wall kept at s {Sg[j]:.0f} (+-{half * ds:.0f} m)")
        h, i = side_hit[sd], 0
        while i < len(h):
            if not h[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(h) and h[j + 1]:
                j += 1
            a, b = (Sg[i] - pad) % Lg, (Sg[j] + pad) % Lg
            out.append([round(a, 1), round(b, 1), sd])
            i = j + 1
    return out


cfg["openWallsAt"] = _open_walls()
print(
    f"  walls opened (the lap close to itself, paving where a wall would stand): {len(cfg['openWallsAt'])} stretches (L {sum(1 for x in cfg['openWallsAt'] if x[2] == 'L')}, R {sum(1 for x in cfg['openWallsAt'] if x[2] == 'R')})"
)
OUT.with_suffix(".json").write_text(json.dumps(cfg, indent=1, ensure_ascii=False))
print("settings", OUT.with_suffix(".json"))
