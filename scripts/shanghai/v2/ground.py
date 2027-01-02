"""Ground dressing gravel traps, asphalt / concrete run-off, painted run-off, tyre-wall bases, from
v2/ground.json, in the working frame. build3d.py cuts them out of the grass (paving and kerbs always win).

Two kinds of entry, both drawn by hand from measured numbers (satellite pictures; colours from the 2026 race weekend):
  areas:      {"id", "material", "pts": [[x, y], ...], "snap": bool}   a closed outline; snap = grow it onto the
              paving within SNAP m (it was drawn against an older edge; the gap would show as a grass sliver)
  edge_bands: {"id", "material", "road": "GP", "side": "left|right", "s0", "s1", "d0", "d1"}   a band d0..d1 m out
              from the road's edge between stations s0..s1 (left / right in the direction of travel); d0 / d1 are a
              number or knots [[s, d], ...] read off the imagery (monotone cubic through them, so the outline is
              smooth and passes through every knot); square ends across the road, corners rounded ROUND m
"sections": [[length, material], ...] on an area or band splits it along the road into repeating painted sections
(the race-week graphics come in blocks of colour).
  lettering:  {"id", "material", "text", "start": [x, y], "dir_deg", "length", "cap"}   painted letters on grass (the
              circuit's own name only), Chakra Petch Bold Italic outlines: baseline from start along dir_deg (compass,
              0 = north), stretched to length m; cap = the measured cap height, a check only
"""

import json
from pathlib import Path
import numpy as np
import shapely
from clip import clip_rect
from shapely import wkt
from shapely.geometry import Polygon
from shapely.ops import unary_union

V2 = Path(__file__).resolve().parent
SNAP = 1.5
ROUND = 0.8  # corner radius of a band's ends (m)


def _frame(N, road):
    C = np.array(N["roads"][road]["centre"], float)
    S = __import__("glab").arc(C)
    T = np.gradient(C, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    L = np.c_[-T[:, 1], T[:, 0]]  # left normal
    return C, S, L


def _knots(d, ss):
    if isinstance(d, (int, float)):
        return np.full(len(ss), float(d))
    from scipy.interpolate import PchipInterpolator

    k = np.array(d, float)
    k = k[np.argsort(k[:, 0])]
    if len(k) == 1:
        return np.full(len(ss), k[0, 1])
    return PchipInterpolator(k[:, 0], k[:, 1], extrapolate=False)(np.clip(ss, k[0, 0], k[-1, 0]))


WALL_SNAP, WALL_UNDER = 1.0, 0.25
_WALLS = {}


def _walls(N):
    """the barrier lines of this build (barriers.lines, the same call build3d makes) in the working frame, one geometry"""
    if "g" not in _WALLS:
        import barriers as BRL, frame as FR, shapely
        from shapely.geometry import MultiLineString

        ls = []
        for r in BRL.lines(N):
            P = np.array(r["pts"], float)
            if len(P) > 1:
                ls.append((np.c_[P[:, 0], -P[:, 2]] - FR.MC) @ np.linalg.inv(FR.MM).T)
        _WALLS["g"] = MultiLineString([x.tolist() for x in ls])
        shapely.prepare(_WALLS["g"])
    return _WALLS["g"]


def _to_walls(N, c, n, hw, e1):
    """(tan strips of varying width at the walls' feet, lap-wide: the section scripts ended bands
    0.4 m short of the face, sampled every 2-5 m against curved walls) wherever a band's outer edge stops less than
    WALL_SNAP m in front of a barrier face, it runs on WALL_UNDER m in under the wall, station by station"""
    import shapely

    try:
        W_ = _walls(N)
    except Exception as ex:
        print("  ground: no barrier lines for the wall snap:", ex)
        return e1
    p0 = c + n * hw[:, None]
    p1 = c + n * (hw + e1 + WALL_SNAP + 0.01)[:, None]
    rays = shapely.linestrings(np.stack([p0, p1], 1))
    hit = shapely.intersection(rays, W_)
    t = shapely.distance(shapely.points(p0), hit)
    t = np.where(shapely.is_empty(hit), np.inf, t)
    snap = np.isfinite(t) & (t > e1 - 0.05) & (t - e1 < WALL_SNAP)
    return np.where(snap, t + WALL_UNDER, e1)


def edge_band(N, road, side, s0, s1, d0, d1, step=0.5, rnd=ROUND):
    """the band d0(s)..d1(s) m out from the road's edge (centre +- width / 2) between s0 and s1"""
    assert side in ("left", "right"), side
    C, S, L = _frame(N, road)
    W = np.array(N["roads"][road]["width"], float)
    sg = 1.0 if side == "left" else -1.0
    ss = np.arange(s0, s1 + 1e-9, step)
    ss[-1] = s1
    c = np.stack([np.interp(ss, S, C[:, j]) for j in (0, 1)], 1)
    n = np.stack([np.interp(ss, S, L[:, j]) for j in (0, 1)], 1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    hw = np.interp(ss, S, W) / 2
    e1 = _knots(d1, ss)
    if road == "GP":
        e1 = _to_walls(N, c, sg * n, hw, e1)
    a = c + sg * n * (hw + _knots(d0, ss))[:, None]
    b = c + sg * n * (hw + e1)[:, None]
    g = Polygon(np.r_[a, b[::-1]]).buffer(0)
    wide = e1 - _knots(d0, ss)
    rnd = min(rnd, 0.45 * float(np.min(wide[wide > 0.02], initial=9.0)))  # a band narrower than twice the radius was deleted whole
    if rnd <= 0.05 or g.area <= 0:
        return g
    return g.buffer(-rnd, join_style=1).buffer(rnd, join_style=1)


def sector(N, road, side, s0, s1, reach=80.0):
    """the region beside `road` on one side between stations s0 and s1 (normals at the ends, out to `reach` m)"""
    C, S, L = _frame(N, road)
    sg = 1.0 if side == "left" else -1.0
    ss = np.linspace(s0, s1, max(2, int(np.ceil(s1 - s0)) + 1))
    I = lambda A: np.stack([np.interp(ss, S, A[:, j]) for j in (0, 1)], 1)
    c, n = I(C), I(L)
    n /= np.linalg.norm(
        n, axis=1, keepdims=True
    )  # at the exact station: taking the next point of the centre line left a grey slot before every painted section
    near = c - sg * n * 2.0
    far = c + sg * n * reach  # reach: only as far as needed: on a spiral a far reach would cross the next part of the lap
    return Polygon(np.r_[near, far[::-1]]).buffer(0)


def _sections(N, road, g, s0, s1, side, pattern, reach=30.0):
    """split g along the road into repeating sections [[length, material], ...] from s0"""
    out = {}
    s = s0
    k = 0
    while s < s1:
        ln, mat = pattern[k % len(pattern)]
        part = g.intersection(sector(N, road, side, s, min(s + ln, s1), reach))
        if not part.is_empty:
            out.setdefault(mat, []).append(part)
        s += ln
        k += 1
    return {m: unary_union(v) for m, v in out.items()}


def _round(b):
    """(blob ends) a band's corner radius: "round" if given; painted bands end square (real
    paint is cut straight), gravel / run-off keep ROUND"""
    return float(b.get("round", ROUND if b["material"] == "gravel" else 0.0))


_KB = {}


def kerb_back(N, kid):
    """(stations, metres from the road's edge) of a built kerb's outer edge (build3d.py writes out/kerbs_built.json before the ground)"""
    if "all" not in _KB:
        _KB["all"] = json.loads((V2 / "out/kerbs_built.json").read_text())
    if kid not in _KB:
        from scipy.spatial import cKDTree

        C, S, L = _frame(N, "GP")
        W = np.array(N["roads"]["GP"]["width"], float)
        o = np.array(_KB["all"][kid]["outer"], float)
        i = cKDTree(C).query(o)[1]
        t = np.gradient(C, axis=0)[i]
        t /= np.linalg.norm(t, axis=1, keepdims=True)
        s = S[i] + ((o - C[i]) * t).sum(1)
        d = np.abs(((o - C[i]) * L[i]).sum(1)) - np.interp(s, S, W) / 2
        k = np.argsort(s)
        _KB[kid] = (s[k], d[k])
    return _KB[kid]


def kerb_bands(N, G):
    """what is painted or paved behind a kerb, measured from the kerb's own back: {"kerb", "side", "layers": [[material,
    width], ...] outwards, "s0" / "s1" (else the kerb's length), "ease": metres over which it swells and thins out}. The
    layers share their ends, so nothing starts before the kerb or runs past it on its own"""
    C, S, L = _frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    out = []
    for b in G.get("kerb_bands", []):
        ks, kd = kerb_back(N, b["kerb"])
        a, e = max(b.get("s0", ks[0]), ks[0]), min(b.get("s1", ks[-1]), ks[-1])
        ss = np.linspace(a, e, int((e - a) / 0.5) + 2)
        sg = 1.0 if b["side"] == "left" else -1.0
        I = lambda A: np.stack([np.interp(ss, S, A[:, j]) for j in (0, 1)], 1)
        n = I(L)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        c, hw, d = I(C), np.interp(ss, S, W) / 2, np.interp(ss, ks, kd)
        d = np.maximum(d, __import__("scipy.ndimage").ndimage.gaussian_filter1d(d, 3.0, mode="nearest"))
        r = b.get("ease", 5.0)
        r = [r, r] if not isinstance(r, list) else r
        q = lambda x: x * x * (3 - 2 * x)
        ease = np.ones(len(ss))
        w = 0.0
        # at the kerb's own ends kerb and bands thin out together, in one curve from the tip (each had its own taper, lumpy)
        wide = sum(l[1] for l in b["layers"]) >= 0.8
        g_, df = np.ones(len(ss)), d.copy()
        for u_, r_, at_ in ((ss - a, r[0], abs(a - ks[0]) < 0.6), (e - ss, r[1], abs(e - ks[-1]) < 0.6)):
            if wide and at_:
                g_ *= np.sin(np.pi / 2 * np.clip(u_ / max(r_, 9.0), 0, 1))
                df[u_ < 6.0] = np.median(d[(u_ >= 6.0) & (u_ < 9.0)]) if ((u_ >= 6.0) & (u_ < 9.0)).any() else np.median(d)
            else:
                g_ *= 1.0
                f_ = q(np.clip(u_ / r_, 0, 1)) if r_ else 1.0
                ease = ease * f_
        for m, wd in b["layers"]:
            w += wd
            D_ = np.maximum(d, (df + w * ease) * g_)
            out.append((m, Polygon(np.r_[c + sg * n * (hw - 0.2)[:, None], (c + sg * n * (hw + D_)[:, None])[::-1]]).buffer(0)))
    return out


def _glyphs(text):
    """a word's outline (Chakra Petch Bold Italic), its left end at 0 and its baseline at 0; the capitals 1 high"""
    import brand_kit as BK

    f = BK._font(BK.CHAKRA)
    gs, cmap, hmtx = f.getGlyphSet(), f.getBestCmap(), f["hmtx"]
    x = 0.0
    gl = []
    for ch in text:
        gn = cmap[ord(ch)]
        pen = _FlatPen()
        gs[gn].draw(pen)
        g = Polygon()
        for r in pen.rings:
            g = g.symmetric_difference(Polygon(np.array(r) + [x, 0]).buffer(0))
        gl.append(g)
        x += hmtx[gn][0]
    g = unary_union(gl)
    x0, _, x1, _ = g.bounds
    k = 1.0 / f["OS/2"].sCapHeight
    return shapely.transform(g, lambda P: (P - [x0, 0]) * k), (x1 - x0) * k


def words(N, G):
    """painted words laid along the road: {"text", "side", "s": its middle, "d": the middle of the letters from the road's
    edge, "length", "height", "material"}; true metres along the line they stand on, bent with it, read from the track ("read": "outside": from beyond it)"""
    out = []
    for e in G.get("words", []):
        if "centre" in e:  # a straight one: "toward" = the reading direction
            g, w = _glyphs(e["text"])
            u = np.array(e["toward"], float)
            u /= np.hypot(*u)
            v = np.array([-u[1], u[0]])
            k = e["length"] / w
            c0 = np.array(e["centre"], float)
            out.append(
                (
                    e["material"],
                    shapely.transform(g, lambda q: c0 + ((q[:, :1] * k - e["length"] / 2) * u) + (q[:, 1:] - 0.5) * e["height"] * v).buffer(
                        0
                    ),
                )
            )
            continue
        C, S, L = _frame(N, "GP")
        W = np.array(N["roads"]["GP"]["width"], float)
        sg = 1.0 if e["side"] == "left" else -1.0
        g, w = _glyphs(e["text"])
        m = (S > e["s"] - 90) & (S < e["s"] + 90)
        ss = np.arange(S[m][0], S[m][-1], 0.5)
        I = lambda A: np.stack([np.interp(ss, S, A[:, j]) for j in (0, 1)], 1)
        n = I(L)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        P = I(C) + sg * n * (np.interp(ss, S, W) / 2 + _knots(e["d"], ss))[:, None]
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
        u0 = np.interp(e["s"], ss, u)
        T = np.gradient(P, axis=0)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        nn = sg * np.c_[-T[:, 1], T[:, 0]]
        k = e["length"] / w

        def tf(q):
            o_ = -1.0 if e.get("read") == "outside" else 1.0
            uu = u0 + o_ * sg * (q[:, 0] * k - e["length"] / 2)
            y = o_ * (q[:, 1] - 0.5) * e["height"]
            J = lambda A: np.stack([np.interp(uu, u, A[:, j]) for j in (0, 1)], 1)
            return J(P) + J(nn) * y[:, None]

        out.append((e.get("material", "paint_white"), shapely.transform(shapely.segmentize(g, 0.12), tf).buffer(0)))
        print(f"  word {e['id']}: {e['text']} {e['length']:.0f} x {e['height']:.1f} m, letters {e['height'] / k:.2f} x their own height")
    return out


HARD = ("runoff_asphalt", "road_grey", "runoff_dark", "runoff_new", "runoff_blue", "paving", "paving_blue")


def build(N, cut=True):
    """{material: geometry (working frame)}, earlier entries in ground.json winning where they overlap; cut=False: the
    areas as drawn, before paving and the other areas are taken out (the run-off zones the access roads open into)"""
    G = json.loads((V2 / "ground.json").read_text())
    paved = wkt.loads(N["network"]).buffer(0)
    road_poly = {k: wkt.loads(v["poly"]).buffer(0) for k, v in N["roads"].items()}
    pieces = []  # (material, geometry) in precedence order
    late = []  # bands under the designed areas but over the site's paving ("under_areas")
    for b in G.get("edge_bands", []):
        band = edge_band(N, b.get("road", "GP"), b["side"], b["s0"], b["s1"], b["d0"], b["d1"], rnd=_round(b))
        if b.get("soft"):
            band = band.buffer(b["soft"], join_style=1).buffer(-b["soft"], join_style=1)  # its inner corner painted as a curve
        if b.get("under_areas"):
            late.append((b["material"], band))
            continue
        if "sections" in b:
            for m, g in _sections(N, b.get("road", "GP"), band, b["s0"], b["s1"], b["side"], b["sections"]).items():
                pieces.append((m, g))
        else:
            pieces.append((b["material"], band))
    pieces[:0] = [
        (a["material"], Polygon(a["pts"]).buffer(0)) for a in G.get("areas", []) if a.get("first")
    ]  # service roads that cross a gravel band: they were under it
    kb_ = kerb_bands(N, G)
    pieces[:0] = kb_
    for a in G.get("areas", []):
        if a.get("section") == "site" and late:
            pieces += late
            late = []
        g = Polygon(a["pts"]).buffer(0)
        if a.get("snap"):
            g = unary_union([g, g.buffer(SNAP).intersection(paved.buffer(SNAP))]).buffer(0)
        if "sections" in a:
            for m, gg in _sections(N, a["road"], g, a["s0"], a["s1"], a["side"], a["sections"]).items():
                pieces.append((m, gg))
        else:
            pieces.append((a["material"], g))
    pieces += late
    if cut and G.get("lanes"):  # the marshals' lanes: over grass and gravel, under run-off asphalt, pavers and paint
        hard = [g for m, g in pieces[len(kb_) :] if m in HARD or m.startswith("paint_") and m != "paint_lawn"]
        T_ = shapely.STRtree(hard)
        ln = []
        for a in G["lanes"]:
            g = Polygon(a["pts"]).buffer(0)
            h = [hard[i] for i in T_.query(g, predicate="intersects")]
            ln.append((a["material"], g.difference(unary_union(h)).buffer(0) if h else g))
        pieces[:0] = ln
    pieces[:0] = words(N, G)
    parts = {}
    if not cut:
        for m, g in pieces:
            parts.setdefault(m, []).append(g)
        out = {m: gs[0] if len(gs) == 1 else unary_union(gs).buffer(0) for m, gs in parts.items()}
        out.pop("grass", None)
        return out
    # each piece is cut only by the paving and the earlier pieces near it: merging everything done so far for
    # every new piece was most of the build's time. Same result: what lies outside a piece's own box cannot cut it
    done, boxes = [], np.empty((0, 4))
    for m, g in pieces:
        if g.is_empty:
            continue
        x0, y0, x1, y1 = g.bounds
        near = clip_rect(paved, x0 - 1, y0 - 1, x1 + 1, y1 + 1)
        hit = np.flatnonzero((boxes[:, 0] <= x1) & (boxes[:, 2] >= x0) & (boxes[:, 1] <= y1) & (boxes[:, 3] >= y0))
        prev = [done[i] for i in hit if done[i].intersects(g)]
        if not near.is_empty:
            g = g.difference(near.buffer(0))
        if prev:
            g = g.difference(unary_union(prev))
        g = g.buffer(0)
        if g.is_empty:
            continue
        parts.setdefault(m, []).append(g)
        done.append(g)
        boxes = np.r_[boxes, [g.bounds]]
    out = {m: gs[0] if len(gs) == 1 else unary_union(gs).buffer(0) for m, gs in parts.items()}
    out.pop("grass", None)  # "grass": a verge kept clear of the bands below it
    return out


class _FlatPen:
    """glyph outlines as polylines (curves flattened to 8 segments)"""

    def __init__(s):
        s.rings, s.cur = [], []

    def moveTo(s, p):
        s.cur = [p]

    def lineTo(s, p):
        s.cur.append(p)

    def curveTo(s, *ps):
        p0 = s.cur[-1]
        p1, p2, p3 = ps[-3:] if len(ps) >= 3 else (p0, ps[0], ps[-1])
        for t in np.linspace(0, 1, 9)[1:]:
            a = (1 - t) ** 3
            b = 3 * (1 - t) ** 2 * t
            c = 3 * (1 - t) * t * t
            d = t**3
            s.cur.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))

    def qCurveTo(s, *ps):
        from fontTools.pens.basePen import decomposeQuadraticSegment

        if ps[-1] is None:
            ps = ps[:-1]
        for q, e in decomposeQuadraticSegment(list(ps)):
            p0 = s.cur[-1]
            for t in np.linspace(0, 1, 9)[1:]:
                s.cur.append(
                    (
                        (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * q[0] + t * t * e[0],
                        (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * q[1] + t * t * e[1],
                    )
                )

    def closePath(s):
        if len(s.cur) > 2:
            s.rings.append(s.cur)
        s.cur = []

    endPath = closePath

    def addComponent(s, *a):
        raise ValueError("composite glyph")


def lettering(N):
    """{material: polygon} of the painted letters (working frame)"""
    import brand_kit as BK

    G = json.loads((V2 / "ground.json").read_text())
    out = {}
    for e in G.get("lettering", []):
        f = BK._font(BK.CHAKRA)
        gs, cmap, hmtx = f.getGlyphSet(), f.getBestCmap(), f["hmtx"]
        x = 0.0
        glyphs = []
        for ch in e["text"]:
            gn = cmap[ord(ch)]
            pen = _FlatPen()
            gs[gn].draw(pen)
            g = Polygon()
            for r in pen.rings:
                g = g.symmetric_difference(Polygon(np.array(r) + [x, 0]).buffer(0))  # even-odd: counters
            glyphs.append(g)
            x += hmtx[gn][0]
        g = unary_union(glyphs)
        x0, _, x1, _ = g.bounds
        k = e["length"] / (x1 - x0)
        a = np.radians(e["dir_deg"])
        d = np.array([np.sin(a), np.cos(a)])
        u = np.array([-d[1], d[0]])  # up = left of the reading direction
        P0 = np.array(e["start"], float)

        def tf(ring):
            q = (np.asarray(ring) - [x0, 0]) * k
            return P0 + q[:, :1] * d + q[:, 1:] * u

        polys = [Polygon(tf(p.exterior.coords), [tf(i.coords) for i in p.interiors]) for p in getattr(g, "geoms", [g])]
        g = unary_union(polys).buffer(0)
        out[e["material"]] = unary_union([out.get(e["material"], Polygon()), g])
        print(
            f"  lettering {e['id']}: '{e['text']}' {e['length']:.1f} m, cap {f['OS/2'].sCapHeight * k:.2f} m (measured {e['cap']}), {g.area:.0f} m2"
        )
    return out


if __name__ == "__main__":
    N = json.loads((V2 / "out/roads2d.json").read_text())
    for m, g in build(N).items():
        print(f"{m:20s} {g.area:9.0f} m2 (working)")
