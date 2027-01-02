"""The painted road markings, placed by hand. Everything comes from v2/lines.json:
  - gp_edges: the GP's edge lines (the measured edge is the line's outside), solid except the dashed stretches listed;
  - road_edges: the edge lines of the pit lane and of every layout road (they stop where another road or the GP
    takes over, except where the file says a line runs on, e.g. the pit exit line);
  - lines: single lines given as (s, lat) points along a road (the pit entry dashes, the link's lane divider);
  - across: lines across the GP (control, start, SC1, SC2);
  - the pit speed-limit lines where the FIA pit lane drawing puts them;
  - grid: the boxes from measured numbers (open box, thick front bar, side lines, L corners, the yellow bar).
Returns {"white": geometry, "yellow": geometry} in the working frame and the grid as [(front s, lat centre, side,
lat min, lat max)] for track_data_post.py (the cars stand in the painted boxes)."""

import json
from pathlib import Path
import numpy as np
import shapely
from shapely.geometry import Polygon, LineString, Point
from shapely.ops import unary_union, substring

V2 = Path(__file__).resolve().parent
SPEC = json.loads((V2 / "lines.json").read_text())


def _arclen(C):
    return __import__("glab").arc(C)


def _frame(C):
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    return t, np.stack([-t[:, 1], t[:, 0]], 1)


def at(C, pts):
    """road-relative (s, lat) -> working-frame points along centre C (+ lat = left)"""
    C = np.asarray(C, float)
    S = _arclen(C)
    t, n = _frame(C)
    out = []
    for s, lat in pts:
        s = float(np.clip(s, 0, S[-1]))
        p = np.array([np.interp(s, S, C[:, 0]), np.interp(s, S, C[:, 1])])
        nn = np.array([np.interp(s, S, n[:, 0]), np.interp(s, S, n[:, 1])])
        nn /= np.linalg.norm(nn)
        out.append(p + nn * lat)
    return np.array(out)


def stroke(line, width, dash=None):
    """a painted stroke along a LineString: flat ends; dashed as [on, off] metres"""
    if line.length < 1e-3:
        return Polygon()
    if not dash:
        return line.buffer(width / 2, cap_style=2, join_style=2)
    on, off = dash
    parts = []
    d = 0.0
    while d < line.length:
        parts.append(substring(line, d, min(d + on, line.length)).buffer(width / 2, cap_style=2, join_style=2))
        d += on + off
    return unary_union(parts)


def bar(C, s, l0, l1, t, back=False):
    C = np.asarray(C, float)
    S = _arclen(C)
    p = np.array([np.interp(s, S, C[:, 0]), np.interp(s, S, C[:, 1])])
    q = np.array([np.interp(s + 0.5, S, C[:, 0]), np.interp(s + 0.5, S, C[:, 1])]) - np.array(
        [np.interp(s - 0.5, S, C[:, 0]), np.interp(s - 0.5, S, C[:, 1])]
    )
    tg = q / np.linalg.norm(q)
    n = np.array([-tg[1], tg[0]])
    d = -t if back else t
    return Polygon([p + n * l0, p + n * l1, p + n * l1 + tg * d, p + n * l0 + tg * d])


def edge_line(poly, C, side, width, s0=None, s1=None):
    """the strip just inside one edge of a road (left / right of its centre direction), optionally only s0..s1"""
    C = np.asarray(C, float)
    S = _arclen(C)
    t, n = _frame(C)
    sg = 1.0 if side == "L" else -1.0
    a = 0 if s0 is None else int(np.searchsorted(S, s0))
    b = len(C) if s1 is None else int(np.searchsorted(S, s1))
    if b - a < 2:
        return Polygon()
    probe = []  # the edge: where the normal from each station leaves the road
    for i in range(a, b):
        ray = LineString([C[i], C[i] + n[i] * sg * 60])
        X = ray.intersection(poly.boundary)
        pts = [np.array(g.coords[0]) for g in getattr(X, "geoms", [X]) if not g.is_empty and g.geom_type == "Point"]
        if pts:
            probe.append(min(pts, key=lambda q: np.linalg.norm(q - C[i])))
    if len(probe) < 2:
        return Polygon()
    E = LineString(probe)
    band = E.buffer(width, cap_style=2, single_sided=False)
    return band.intersection(poly).buffer(0)


def dashed_edge(poly, C, side, width, s0, s1, dash):
    """dashes along one edge over s0..s1: the edge traced once, cut into [on, off] along its own length"""
    C = np.asarray(C, float)
    S = _arclen(C)
    t, n = _frame(C)
    sg = 1.0 if side == "L" else -1.0
    a, b = int(np.searchsorted(S, s0)), int(np.searchsorted(S, s1))
    probe = []
    for i in range(a, min(b, len(C))):
        ray = LineString([C[i], C[i] + n[i] * sg * 60])
        X = ray.intersection(poly.boundary)
        pts = [np.array(g.coords[0]) for g in getattr(X, "geoms", [X]) if not g.is_empty and g.geom_type == "Point"]
        if pts:
            probe.append(min(pts, key=lambda q: np.linalg.norm(q - C[i])))
    if len(probe) < 2:
        return Polygon(), Polygon()
    E = LineString(probe)
    on, off = dash
    parts = []
    d = 0.0
    while d < E.length:
        parts.append(substring(E, d, min(d + on, E.length)).buffer(width, cap_style=2))
        d += on + off
    full = E.buffer(width + 0.05, cap_style=2).intersection(poly)
    return unary_union(parts).intersection(poly).buffer(0), full.buffer(0)


# the two 80 km/h lines and the first / last box, metres along the PIT road (the FIA drawing is not to scale). Lines: where the
# FIA's own photos show them (the 80 board before the gantry, the light at the end of the pit wall), read on four satellite photos; 385 m
# apart, as the official pit times say. Boxes: where the cars stand still in 16 real stops of 2024 / 2025: one every 25.2 m
PIT_LIMIT, PIT_BOX = (255.15, 638.95), (374.45, 625.95)


def limit_s(N2D):
    return PIT_LIMIT


# ---- pit boxes ----------
# The FIA's 2026 pit lane drawing numbers 33 garages (A-C, then 1-33 in team order, gaps between the garage blocks);
# 11 teams x 3 garages, and as at every F1 race each team has ONE box on the working lane, in front of the middle of its
# three garages (two cars of a team share it). Each box: a white outline round where the car stops (BOX_L along x
# BOX_W across, lines BOX_LINE wide, the front stop line BOX_FRONT), and the box number painted BOX_NUM_GAP behind it,
# upright for a driver coming down the lane. Shared by build3d (the paint) and track_data_post (pitLane.boxes), so a
# box and its marking are always the same spot.
GARAGE_CELLS = (
    ["A", "B", "C", None]
    + [str(g) for g in range(1, 7)]
    + [None]
    + [str(g) for g in range(7, 13)]
    + [None]
    + [str(g) for g in range(13, 19)]
    + [None]
    + [str(g) for g in range(19, 25)]
    + [None]
    + [str(g) for g in range(25, 31)]
    + [None]
    + [str(g) for g in range(31, 34)]
)
TEAMS, BOX_L, BOX_W, BOX_LINE, BOX_FRONT, BOX_NUM_H, BOX_NUM_GAP = 11, 6.5, 3.0, 0.10, 0.20, 1.6, 1.2


def pit_boxes(N2D):
    """[(number 1..11, centre (2,) working frame, unit heading along the lane towards the exit, garages)] entry end first"""
    PIT = np.array(N2D["roads"]["PIT"]["centre"])
    AP = np.array(N2D["roads"]["APRON_PIT_WORKING"]["centre"])
    if np.linalg.norm(AP[0] - PIT[0]) > np.linalg.norm(AP[-1] - PIT[0]):
        AP = AP[::-1]  # entry end first
    AS = _arclen(AP)
    out = []
    PS = _arclen(PIT)
    at = lambda s: AS[int(np.argmin(np.linalg.norm(AP - [np.interp(s, PS, PIT[:, j]) for j in (0, 1)], axis=1)))]
    for k in range(1, TEAMS + 1):
        a = at(PIT_BOX[0] + (PIT_BOX[1] - PIT_BOX[0]) * (k - 1) / (TEAMS - 1))
        c = np.array([np.interp(a, AS, AP[:, 0]), np.interp(a, AS, AP[:, 1])])
        c1 = np.array([np.interp(a + 1, AS, AP[:, 0]), np.interp(a + 1, AS, AP[:, 1])])
        d = (c1 - c) / np.linalg.norm(c1 - c)
        c = c + 1.6 * np.array([-d[1], d[0]])
        out.append((k, c, d, [3 * k - 2, 3 * k - 1, 3 * k]))  # nearer the lane than the garages
    return out


# the painted strip between the fast lane and the garages' concrete (race film 2024, 171 s; the FIA's pit exit photo): a 2 m band between two
# white lines, one word after the other in turns of blue and green, 11 m each, ending flush at the exit light's line. Metres along the PIT
# road; the strip lies on the lane's garage side. Both lines run on past the words, the outer one along the asphalt's edge, the inner one
# bending out until it meets it: at STRIP_RUN[0] before the first word, at STRIP_OUT behind the last
STRIP_S, STRIP_W, STRIP_LINE, STRIP_WORDS = (
    (353.0, 638.95),
    2.0,
    0.15,
    (("SHANGHAI", "paint_blue", 11.0), ("LIBRECORSA", "paint_green", 11.0)),
)
STRIP_RUN, STRIP_OUT = (282.0, 310.0), 650.0


def strip_inner(s):
    """how far in from the lane's garage-side edge the strip's inner line lies"""
    u = np.clip((s - STRIP_RUN[0]) / (STRIP_RUN[1] - STRIP_RUN[0]), 0, 1)
    return STRIP_LINE + (STRIP_W - STRIP_LINE) * u**2 * (3 - 2 * u)


def _pit_at(N2D):
    """pt(s, d): d metres in from the pit lane's garage-side edge"""
    C = np.array(N2D["roads"]["PIT"]["centre"])
    W = np.array(N2D["roads"]["PIT"]["width"])
    S = _arclen(C)
    T = np.gradient(C, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    L = np.c_[-T[:, 1], T[:, 0]]
    I = lambda A, s: np.stack([np.interp(s, S, A[:, j]) for j in (0, 1)], 1)
    return lambda s, d: I(C, s) + I(L, s) * (np.asarray(d) - np.interp(s, S, W) / 2)[:, None]


def pit_strip_bend(N2D):
    """where the lane's garage-side edge has no line of its own: beside the inner line's bend, and past the strip's end"""
    pt = _pit_at(N2D)
    q = lambda a, b: Polygon(
        np.r_[pt(np.linspace(a, b, 60), np.full(60, -0.5)), pt(np.linspace(a, b, 60), np.full(60, 0.25))[::-1]]
    ).buffer(0)
    return unary_union([q(STRIP_RUN[0] + 3.0, STRIP_RUN[1]), q(STRIP_S[1], STRIP_S[1] + 4.0)])


def pit_strip(N2D):
    """{"white": lines and words, "paint_green": .., "paint_blue": ..} (working frame)"""
    import ground as GND

    pt = _pit_at(N2D)

    def band(a, b, d0, d1):
        s = np.linspace(a, b, int((b - a) / 0.5) + 2)
        f = lambda d: d(s) if callable(d) else np.full(len(s), d)
        return Polygon(np.r_[pt(s, f(d0)), pt(s, f(d1))[::-1]]).buffer(0)

    a, b = STRIP_S
    out = {
        "white": [
            band(STRIP_RUN[0], STRIP_OUT, 0.0, STRIP_LINE),
            band(STRIP_RUN[0], b, lambda s: strip_inner(s) - STRIP_LINE, strip_inner),
        ],
        "paint_green": [],
        "paint_blue": [],
    }
    n = int(round((b - a) / sum(w[2] for w in STRIP_WORDS)))
    k = (b - a) / (n * sum(w[2] for w in STRIP_WORDS))
    s = a
    for _ in range(n):
        for txt, col, ln in STRIP_WORDS:
            e = s + ln * k
            out[col].append(band(s, e, STRIP_LINE, STRIP_W - STRIP_LINE))
            g, w = GND._glyphs(txt)
            h = 1.25
            l = min(ln * k - 1.6, w * h * 1.25)
            f = l / w
            m = (s + e) / 2
            g = shapely.transform(shapely.segmentize(g, 0.1), lambda q: pt(m + (l / 2 - q[:, 0] * f), STRIP_W / 2 - (q[:, 1] - 0.5) * h))
            out["white"].append(g.buffer(0))
            s = e
    out = {c: unary_union(g).buffer(0) for c, g in out.items()}
    for c in ("paint_green", "paint_blue"):
        out[c] = out[c].difference(out["white"]).buffer(0)
    return out


# block digits (own design, a stencil-like stroke font on a 2 x 4 grid: x across 0..2, y up 0..4)
_DIGITS = {
    "0": [[(0, 0), (2, 0), (2, 4), (0, 4), (0, 0)]],
    "1": [[(1, 0), (1, 4), (0.4, 3.4)], [(0.3, 0), (1.7, 0)]],
    "2": [[(0, 4), (2, 4), (2, 2), (0, 2), (0, 0), (2, 0)]],
    "3": [[(0, 4), (2, 4), (2, 0), (0, 0)], [(0.5, 2), (2, 2)]],
    "4": [[(0, 4), (0, 2), (2, 2)], [(1.6, 4), (1.6, 0)]],
    "5": [[(2, 4), (0, 4), (0, 2), (2, 2), (2, 0), (0, 0)]],
    "6": [[(2, 4), (0, 4), (0, 0), (2, 0), (2, 2), (0, 2)]],
    "7": [[(0, 4), (2, 4), (0.8, 0)]],
    "8": [[(0, 0), (2, 0), (2, 4), (0, 4), (0, 0)], [(0, 2), (2, 2)]],
    "9": [[(0, 0), (2, 0), (2, 4), (0, 4), (0, 2), (2, 2)]],
}


def _number(txt, centre, fwd, height, stroke_w):
    """the digits of txt painted on the ground, centred at centre, reading upright for a driver heading along fwd"""
    right = np.array([fwd[1], -fwd[0]])
    sc = height / 4.0
    gap = 0.8
    wd = len(txt) * 2 + (len(txt) - 1) * gap
    parts = []
    for j, ch in enumerate(txt):
        x0 = j * (2 + gap) - wd / 2
        for poly in _DIGITS[ch]:
            P = np.array([centre + right * (x0 + x) * sc + fwd * (y - 2) * sc for x, y in poly])
            parts.append(LineString(P).buffer(stroke_w / 2, cap_style=2, join_style=2))
    return unary_union(parts)


def pit_box_paint(N2D):
    shapes = []
    for k, c, d, _ in pit_boxes(N2D):
        r = np.array([d[1], -d[0]])
        hl, hw = BOX_L / 2, BOX_W / 2
        ring = Polygon([c - d * hl - r * hw, c + d * hl - r * hw, c + d * hl + r * hw, c - d * hl + r * hw])
        outline = ring.difference(ring.buffer(-BOX_LINE, join_style=2))
        front = LineString([c + d * hl - r * hw, c + d * hl + r * hw]).buffer(BOX_FRONT / 2, cap_style=2).intersection(ring)
        num = _number(str(k), c - d * (hl + BOX_NUM_GAP + BOX_NUM_H / 2), d, BOX_NUM_H, 0.15)
        shapes += [outline, front, num]
    return unary_union(shapes)


def grid_hand(N2D):
    g = SPEC["grid"]
    out = []
    for k in range(g["slots"]):
        side = g["pole_side"] if k % 2 == 0 else ("R" if g["pole_side"] == "L" else "L")
        sg = 1.0 if side == "L" else -1.0
        sf = g["start_s"] - g["pole_behind"] - k * g["stagger"]
        c = sg * g["centre_lat"]
        hw = g["bar"][0] / 2
        out.append((sf, c, side, c - hw, c + hw))
    return out


def grid_read(N2D):  # the name track_data_post.py imports
    return grid_hand(N2D), SPEC["grid"]["start_s"]


def _along_gp(poly, GP, w, near=0.25, max_deg=8.0, step=0.25, far_gp=True):
    """the parts of a road's outline that run along the GP's edge (within `near` m and within `max_deg` of parallel),
    as a band to erase: there the GP's own edge line is the line (a second line just inside the
    GP edge where West Long merges). An edge meeting the GP square is not parallel and keeps its line to the GP line."""
    from shapely.geometry import MultiLineString

    rings = (
        [poly.exterior] + list(poly.interiors)
        if poly.geom_type == "Polygon"
        else [r for g in poly.geoms for r in [g.exterior, *g.interiors]]
    )
    gb = GP.boundary
    zone = GP.boundary.buffer(near)
    runs = []
    for ring in rings:
        if not ring.intersects(zone):
            continue
        L = ring.length
        ts = np.arange(0, L, step)
        pts = [ring.interpolate(t_) for t_ in ts]
        ok = []
        for t_, p_ in zip(ts, pts):
            if not zone.contains(p_):
                ok.append(False)
                continue
            a0, a1 = np.array(ring.interpolate(t_ - 0.5).coords[0]), np.array(ring.interpolate(t_ + 0.5).coords[0])
            u = gb.project(p_)
            g0, g1 = np.array(gb.interpolate(u - 0.5).coords[0]), np.array(gb.interpolate(u + 0.5).coords[0])
            d1, d2 = a1 - a0, g1 - g0
            c = abs(d1 @ d2) / (np.linalg.norm(d1) * np.linalg.norm(d2) + 1e-9)
            nn_ = np.array([-d1[1], d1[0]]) / (np.linalg.norm(d1) + 1e-9)
            q1, q2 = Point(*(np.array(p_.coords[0]) + nn_ * 0.4)), Point(*(np.array(p_.coords[0]) - nn_ * 0.4))
            outside = q2 if poly.contains(q1) else q1  # the far side of this road's edge
            ok.append(c >= np.cos(np.radians(max_deg)) and GP.contains(outside) == far_gp)  # far_gp: the GP's paving beyond it; else grass
            # (at the T16 pit entry the GP's arc is tangent to the link's straight right edge, whose far
            # side is grass: its line was wrongly erased)
        cur = []
        for f, p_ in zip(ok, pts):
            if f:
                cur.append(p_.coords[0])
            elif len(cur) > 1:
                runs.append(cur)
                cur = []
            else:
                cur = []
        if len(cur) > 1:
            runs.append(cur)
    if not runs:
        return Polygon()
    return MultiLineString(runs).buffer(w + 0.1, cap_style=2)


def outline_edges(N2D, P, C, log=print):
    """edge lines from ONE outline: every lined road merged, the line
    painted just inside that outline. A stretch of outline belongs to the road whose edge it is (its width, its dashes);
    where lined roads join there is no outline, so no join rules. Spec: SPEC["outline"]:
      roads:   {road: line width}             the lined roads (all others: no line)
      dashed:  [{road, side, s0, s1, dash}]  that road's edge dashed over s0..s1 (outline or mouth part)
      mouths:  [{road, across: [...], sides}] that road's edge stays painted where it runs across those roads
               (a track limit over a junction: West Long past the slip / links, the pit lane over West Long ...)"""
    O = SPEC["outline"]
    W_ = O["roads"]
    lined = [k for k in W_ if k in P and k != "GP"]  # the GP keeps its own block
    U = unary_union([P[k] for k in lined + ["GP"]]).buffer(0.05, join_style=2).buffer(-0.05, join_style=2)  # hairline gaps closed
    U = U.buffer(-0.03, join_style=2).buffer(0.03, join_style=2)  # ... and jogs under 3 cm smoothed out (a 1 cm poke made a tick)
    parts = []
    _BANDS = {}
    for k in lined:
        w = W_[k]
        Bk = P[k].difference(P[k].buffer(-w, join_style=2)).buffer(0)  # this road's own edge band
        if w not in _BANDS:
            _BANDS[w] = U.intersection(U.boundary.buffer(w + 0.02, 16)).buffer(0)  # true distance: no mitre spike past a gore tip
        on_outline = _BANDS[w]  # the merged outline's band (no spike at gore tips)
        piece = Bk.intersection(on_outline.buffer(0.01)).buffer(0)
        for m in O.get("mouths", []):
            if m["road"] != k:
                continue
            acr = unary_union([P[a] for a in m["across"] if a in P]).buffer(0.05)
            busy = [P[o] for o in lined + ["GP"] if o != k and o not in m["across"] and o not in m.get("also", [])]
            if busy:
                acr = acr.difference(unary_union(busy).buffer(0.05))  # only where the crossed road is the only other one
            sides = m.get("sides", ["L", "R"])
            s0, s1 = m.get("s0"), m.get("s1")
            sb = unary_union([edge_line(P[k], C[k], sd, w + 0.02, s0, s1) for sd in sides])  # side edges only: never across its ends
            mp = Bk.intersection(acr).intersection(sb.buffer(0.01))
            for j, jn in ((0, 1), (-1, -2)):  # never along its own end edges
                tg = C[k][jn] - C[k][j]
                tg = tg / np.linalg.norm(tg)
                nn = np.array([-tg[1], tg[0]])
                mp = mp.difference(
                    LineString([C[k][j] - nn * 30, C[k][j] + nn * 30]).buffer(w + 0.08, cap_style=2).difference(sb.buffer(-0.001))
                )
            piece = unary_union([piece, mp]).buffer(0)
        for dz in O.get("dashed", []):
            if dz["road"] != k:
                continue
            dashes, full = dashed_edge(P[k], C[k], dz["side"], w, dz["s0"], dz["s1"], dz["dash"])
            piece = unary_union([piece.difference(full.buffer(0.02)), dashes.intersection(piece.buffer(0.02))]).buffer(0)
        for sk in O.get("skip", []):  # a stretch with no edge line (the T11 link's mouth)
            if sk["road"] == k:
                piece = piece.difference(Polygon(sk["pts"])).buffer(0)
        others_u = unary_union([P[o] for o in lined + ["GP"] if o != k]).buffer(0.1)
        for j, jn in ((0, 1), (-1, -2)):  # a free (dead) end: no line across it
            if others_u.contains(Point(*C[k][j])):
                continue  # joined: its end is inside the paving (no outline there)
            tg = C[k][jn] - C[k][j]
            tg = tg / np.linalg.norm(tg)
            nn = np.array([-tg[1], tg[0]])
            hw = 0.6 * float(np.max(np.linalg.norm(np.diff(C[k], axis=0), axis=1)) * 0 + 30.0)
            cap = LineString([C[k][j] - nn * hw, C[k][j] + nn * hw]).buffer(w + 0.08, cap_style=2)
            piece = (
                piece.difference(
                    cap.difference(edge_line(P[k], C[k], "L", w + 0.02).union(edge_line(P[k], C[k], "R", w + 0.02)).buffer(0.01))
                )
                .buffer(-0.04)
                .buffer(0.04)
            )
        parts.append(piece.buffer(-0.03).buffer(0.03))  # no slivers under 6 cm
    log(
        f"  edge lines from one outline: {len(lined)} lined roads, {len(O.get('mouths', []))} mouth rules, {len(O.get('dashed', []))} dashed stretches"
    )
    out = unary_union(parts).buffer(0)
    keep = [
        g for g in getattr(out, "geoms", [out]) if g.area >= 0.25
    ]  # no stray fragments (a full dash is 0.3 m2; 0.18 m2 tick at the pit start)
    log(f"  dropped {len(getattr(out, 'geoms', [out])) - len(keep)} stray line fragments")
    return unary_union(keep), U


def build(N2D, log=print):
    from shapely import wkt

    R = N2D["roads"]
    P = {k: wkt.loads(v["poly"]) for k, v in R.items()}
    C = {k: np.array(v["centre"]) for k, v in R.items()}
    GP = P["GP"]
    white, yellow = [], []
    # GP edge lines: the ring strip, with the dashed stretches cut into dashes
    ge = SPEC["gp_edges"]
    band = GP.difference(GP.buffer(-ge["width"], join_style=2)).buffer(0)
    for dz in ge.get("dashed", []):
        dashes, full = dashed_edge(GP, C["GP"], dz["side"], ge["width"], dz["s0"], dz["s1"], dz["dash"])
        band = unary_union([band.difference(full.buffer(0.02))] + ([] if dz.get("off") else [dashes])).buffer(
            0
        )  # "off": no line there at all (the pit exit line leaves the edge)
    for gd in ge.get("dashed_between", []):  # a stretch of the GP edge line between two points, dashed
        ring = min(
            [LineString(GP.exterior.coords)] + [LineString(r.coords) for r in GP.interiors], key=lambda rr: rr.distance(Point(*gd["a"]))
        )
        u0, u1 = sorted((ring.project(Point(*gd["a"])), ring.project(Point(*gd["b"]))))
        seg = substring(ring, u0, u1)
        if gd.get("anchor") == "b" and Point(seg.coords[-1]).distance(Point(*gd["b"])) < Point(seg.coords[0]).distance(Point(*gd["b"])):
            seg = LineString(list(seg.coords)[::-1])  # start the pattern at b: a dash runs into the line there
        if seg.length > 0.5:
            band = band.difference(seg.buffer(ge["width"] + 0.05, cap_style=2)).buffer(0)
            white.append(stroke(seg, 2 * ge["width"], gd["dash"]).intersection(GP).buffer(0))
            if gd.get("stop_inside"):  # beyond b the GP's edge runs inside this road's paving:
                inside = P[gd["stop_inside"]].buffer(-0.02)
                ub = ring.project(Point(*gd["b"]))
                ua = ring.project(Point(*gd["a"]))
                sgn = 1.0 if ub > ua else -1.0
                u = ub
                L_ = ring.length  # walk on from b, away from a, while inside it
                while inside.contains(ring.interpolate((u + sgn * 0.1) % L_)) and abs(u - ub) < 50:
                    u += sgn * 0.1
                if abs(u - ub) > 0.1:
                    tail = substring(ring, min(ub, u), max(ub, u))
                    band = band.difference(tail.buffer(ge["width"] + 0.05, cap_style=2)).buffer(0)  # no line there
    if "outline" in SPEC:  # the one-outline edge lines replace both blocks
        _ol, _U = outline_edges(N2D, P, C, log)
        white.append(_ol.difference(pit_strip_bend(N2D)).buffer(0))  # the GP's own lines (above) stay as approved
    white.append(band)
    # pit lane + layout road edges: stop where the GP or another road takes over
    others_all = {k: P[k] for k in P}
    for re_ in [] if "outline" in SPEC else SPEC["road_edges"]:
        rid = re_["road"]
        if rid not in P:
            continue
        w = re_["width"]
        poly = P[rid]
        strip = poly.difference(poly.buffer(-w, join_style=2)).buffer(0)
        strip0 = strip
        for dz in re_.get("dashed", []):
            dashes, full = dashed_edge(poly, C[rid], dz["side"], w, dz["s0"], dz["s1"], dz["dash"])
            strip = unary_union([strip.difference(full.buffer(0.02)), dashes]).buffer(0)
        hw0, hw1 = float(np.array(R[rid]["width"])[0]) / 2, float(np.array(R[rid]["width"])[-1]) / 2  # no line across the road's ends
        for which, j, hw_ in (("start", 0, hw0), ("end", -1, hw1)):
            k = 1 if j == 0 else -2
            tg = C[rid][k] - C[rid][j]
            tg = tg / np.linalg.norm(tg)
            nn = np.array([-tg[1], tg[0]])
            if not re_.get("clip_gp") and GP.buffer(-0.5).contains(Point(C[rid][j])):
                continue  # an end merging into the GP has no
            # visible end: its cross edge lies inside the GP (clipped below) and a cap there cut a side line
            cap = LineString(
                [C[rid][j] - nn * (hw_ + 1.0), C[rid][j] + nn * (hw_ + 1.0)]
            )  # only the end cap (a disc wiped a flared end's lines)
            band_c = cap.buffer(w + 0.08, cap_style=2)
            strip = strip.difference(band_c)
            if which not in re_.get("open_ends", []):
                continue
            # ... and give its side lines back there: along the outline of this road and the one it carries on into
            # (no cross edge at the joint), so the two roads' lines join with no nick
            joined = unary_union([poly] + [P[k] for k in re_.get("keep_beside", []) if k in P]).buffer(0.01)
            strip = unary_union([strip, strip0.intersection(band_c).intersection(joined.boundary.buffer(w + 0.02))])
        strip = strip.buffer(0)
        # where it borders another paved road (a mouth, a lane beside it) there is no edge line; inside the GP only
        # the side the file names runs on (the pit exit line)
        beside_ok = set(re_.get("keep_beside", []))  # roads it lies on, whose lane line its edge IS
        # an edge line stops only at a MOUTH: where another road leaves outward through this edge (its part outside this
        # road); a road lying on this one (a lane on a wider road) erases nothing (gaps at the pit turn)
        mouths = []
        for k, g in others_all.items():
            if k in (rid, "GP") or k in beside_ok or g.distance(poly) >= 0.5:
                continue
            out = g.difference(poly.buffer(0.05)).buffer(-0.05).buffer(0.05)  # the part of it outside this road (slivers dropped)
            if out.is_empty:
                continue  # lying on this road: erases nothing
            mouths.append(g.intersection(out.buffer(w + 0.1)))  # where it crosses this road's edge, bounded by its own edges
        if mouths:
            strip = strip.difference(unary_union(mouths)).buffer(0)  # the line ends AT the other road's edge, where its line runs
        keep_side = re_.get("clip_gp")
        if keep_side:  # clip only the named side inside the GP
            other = "L" if keep_side == "R" else "R"
            cut = edge_line(poly, C[rid], keep_side, w + 0.3).intersection(GP.buffer(0.3))
            strip = strip.difference(cut.buffer(0.05)).buffer(0)
            ends = strip.intersection(GP.buffer(-0.3))
            strip = unary_union([strip.difference(GP.buffer(0.3)), ends])
        else:  # no second line beside the GP's own edge line
            strip = strip.difference(GP.buffer(-0.05)).buffer(
                0
            )  # runs 5 cm INTO the GP's own edge line: no hairline at an acute join (the 0.8 m rule left gaps)
            strip = strip.difference(_along_gp(poly, GP, w)).buffer(0)  # and none where its edge runs ALONG the GP's edge
            outer = _along_gp(poly, GP, w, far_gp=False)  # ... but where that edge is the paving's OUTER edge
            if not outer.is_empty:
                strip = unary_union([strip, strip0.intersection(outer)]).buffer(0)  # (grass beyond) its line stays
        strip = strip.buffer(-0.03).buffer(0.03)  # no slivers under 6 cm (a tick left by a joined road end)
        white.append(strip)
    for ln in SPEC["lines"]:
        if "xy" in ln:  # a line in the working frame, one dash pattern per segment
            xy = ln["xy"]
            segs = ln.get("dash_segments", [None] * (len(xy) - 1))
            for (p0, p1), dz in zip(zip(xy[:-1], xy[1:]), segs):
                if dz and ln.get("dash_anchor") == "end":  # the pattern counted back from the segment's end, a gap first
                    seg = LineString([p1, p0])
                    on, off = dz
                    parts = []
                    dd = off
                    while dd < seg.length:
                        parts.append(substring(seg, dd, min(dd + on, seg.length)).buffer(ln["width"] / 2, cap_style=2))
                        dd += on + off
                    white.append(unary_union(parts))
                else:
                    white.append(stroke(LineString([p0, p1]), ln["width"], dz))
            continue
        pts = ln["pts"]
        Sx = _arclen(C[ln["road"]])[-1]
        pts = [(min(s, Sx), l) for s, l in pts]
        dense = []
        for (s0, l0), (s1, l1) in zip(pts[:-1], pts[1:]):
            for s in np.arange(s0, s1, 0.5):
                dense.append((s, l0 + (l1 - l0) * (s - s0) / max(s1 - s0, 1e-6)))
        dense.append(pts[-1])
        white.append(stroke(LineString(at(C[ln["road"]], dense)), ln["width"], ln.get("dash")))
    GW = np.array(R["GP"]["width"])
    GS = _arclen(C["GP"])
    for ac in SPEC["across"]:
        i = int(np.argmin(np.abs(GS - ac["s"] % GS[-1])))
        q = ac.get("checker")
        if q:  # two rows of squares, set off by one
            # (pole lap 2026) two rows of squares between two thin white lines, from edge line to edge line; the rear line runs on to the pit wall
            b_ = ac["border"]
            dq = ac.get("checker_depth", q)
            hw = GW[i] / 2
            TR = Polygon([p_ for p_ in at(C["GP"], [(ac["s"] - 3, -hw), (ac["s"] + 3, -hw), (ac["s"] + 3, hw), (ac["s"] - 3, hw)])])
            white += [
                bar(C["GP"], ac["s"] + (r_ - 1) * dq, u, u + q, dq).intersection(TR)
                for r_ in (0, 1)
                for u in np.arange(-hw + r_ * q, hw, 2 * q)
            ]
            white += [bar(C["GP"], ac["s"] + v_, -hw, hw, b_) for v_ in (-dq - b_, dq)] + [
                bar(C["GP"], ac["s"] - dq - b_, -hw - 6, -hw, ac["to_wall"]).intersection(GP)
            ]
            continue
        white.append(bar(C["GP"], ac["s"] % GS[-1], -GW[i] / 2 - 0.5, GW[i] / 2 + 0.5, ac["width"]).intersection(GP))
    # pit speed-limit lines
    PC, PW = C["PIT"], np.array(R["PIT"]["width"])
    a, b = limit_s(N2D)
    PS = _arclen(PC)
    for s, t_ in ((a, 0.30), (b, 0.12)):  # the exit's is a thin worn line from the painted strip to the light
        w = float(np.interp(s, PS, PW))
        white.append(bar(PC, s, (-w / 2 + STRIP_W) if s == b else -w / 2, w / 2, t_))
    s = PS[int(np.argmin(np.linalg.norm(PC - at(C["GP"], [(SPEC["across"][0]["s"], 0.0)])[0], axis=1)))]
    w = float(np.interp(s, PS, PW))
    white.append(
        bar(PC, s, -w / 2 + float(strip_inner(s)) - 0.05, w / 2, 0.30)
    )  # the finish line runs on across the pit lane, from line to line (FIA event notes 15.6)
    white.append(pit_strip(N2D)["white"])
    white.append(pit_box_paint(N2D))  # the team pit boxes
    # grid
    g = SPEC["grid"]
    grid = grid_hand(N2D)
    gl, gw = g["side_lines"]
    cb, cbw = g["corner_blocks"]
    bw = g["bar"][1]
    for k_, (sf, c, side, lo, hi) in enumerate(grid):
        sf = sf % _arclen(C["GP"])[-1]  # slots behind the lap start wrap round (32 slots)
        if k_ in g["white_slots"]:
            white += [
                bar(C["GP"], sf, lo, hi, bw, back=True),
                *[
                    bar(C["GP"], sf, *((lo, lo + w_) if e_ == lo else (hi - w_, hi)), l_, back=True)
                    for e_, (l_, w_) in zip((lo, hi) if abs(lo) < abs(hi) else (hi, lo), (g["inner_side"], g["side_lines"]))
                ],
                bar(C["GP"], sf, lo, lo + cbw, cb, back=True),
                bar(C["GP"], sf, hi - cbw, hi, cb, back=True),
            ]
        w0 = hi - lo
        e_, sg_ = (lo, -1) if c > 0 else (hi, 1)
        q = sorted(
            (e_ - sg_ * 0.30 * w0, e_ + sg_ * 1.28 * w0)
        )  # (walk 2024, 1018-1030 s) the long yellow line a little behind the bar: from inside the slot out across the middle of the track
        yellow.append(bar(C["GP"], sf - g["yellow"][2], *q, 0.12, back=True))
        nb = g["numbers"]  # the slot's number beside the inner end of the front line, upright for the driver (grid walk 2026)
        if k_ < nb["to"]:
            p0, p1 = at(C["GP"], [(sf - 0.5, 0.0), (sf + 0.5, 0.0)])
            fw_ = (p1 - p0) / np.linalg.norm(p1 - p0)
            w_ = (len(str(k_ + 1)) * 2.8 - 0.8) * nb["height"] / 4
            white.append(
                _number(str(k_ + 1), at(C["GP"], [(sf - bw / 2, sg_ * (e_ - nb["gap"] - w_ / 2))])[0], fw_, nb["height"], nb["stroke"])
            )
    PAVED = wkt.loads(N2D["network"]).buffer(0)  # paint only on the road (a line poked out)
    from shapely.geometry import Point as _Pt

    Wt = (
        unary_union(white)
        .buffer(0)
        .difference(_Pt(93.0, 26.1).buffer(3.0).intersection(GP.buffer(-(ge["width"] + 0.015))))
        .buffer(0)
        .intersection(PAVED)
        .buffer(0)
    )  # the pit entry's line ends on the track's edge line: its tip stuck out past it
    Yl = unary_union(yellow).buffer(0).difference(Wt).intersection(PAVED).buffer(0)
    log(
        f"  markings (hand, v2/lines.json): white {Wt.area:.0f} m2, yellow {Yl.area:.1f} m2, grid {len(grid)} slots, pit limits {a:.0f} / {b:.0f} m along the pit lane"
    )
    return {"white": Wt, "yellow": Yl}, grid, g["start_s"]
