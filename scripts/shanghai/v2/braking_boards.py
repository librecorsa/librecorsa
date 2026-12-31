"""Braking-distance boards, placed by hand one by one from the race onboards (no rule decides where they go).

Each board: lap s along the GP, side, d = metres out from the GP edge, the face texture (parts/kit_tex/<face>.png).
A solid 1.5 x 0.85 m foam box on the grass, facing the oncoming cars. Used by kit_place.emit."""

import json
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
UP = np.array([0.0, 1.0, 0.0])

BOARDS = [
    # T1 approach (track walk 2024, 24-48 s): pale boards with dark figures on the lawn, 150, 100, 50; the 200 is only on the fence
    {"s": 349.2, "side": "L", "d": 2.75, "face": "brake_150"},
    {"s": 400.2, "side": "L", "d": 2.9, "face": "brake_100"},
    {"s": 452.8, "side": "L", "d": 3.8, "face": "brake_50"},
    {"s": 452.4, "side": "R", "d": 2.75, "face": "brake_50"},  # the right one crossed from three pictures (s 400, 410, 420)
    # the rest of the lap: white boards with dark figures as in the 2024 walk, 50 m apart on both sides of every big stop, on the
    # grass verge; T6 starts at 150 just past the gantry (walk 236 s). Places: T6 (pe_033-041), T11 (pf_055-062), T14 (ph_008-016), T16 (ph_043-054: the right 100 stands 3.5 m past the start of the kerb, s 5035)
    {"s": 1424.0, "side": "L", "d": 2.3, "face": "brake_150"},
    {"s": 1422.0, "side": "R", "d": 1.8, "face": "brake_150"},
    {"s": 1467.0, "side": "L", "d": 3.6, "face": "brake_100"},
    {"s": 1529.7, "side": "L", "d": 2.2, "face": "brake_50"},
    {"s": 1529.3, "side": "R", "d": 2.8, "face": "brake_50"},  # from the air, sprint 2024: no 100 between the two roads
    # T14, from the boards' own width in ph_006-017: 50 m apart to the metre
    {"s": 4589.0, "side": "L", "d": 2.4, "face": "brake_200"},
    {"s": 4587.0, "side": "R", "d": 1.7, "face": "brake_200"},
    {"s": 4640.0, "side": "L", "d": 2.1, "face": "brake_150"},
    {"s": 4640.5, "side": "R", "d": 2.6, "face": "brake_150"},
    {"s": 4693.0, "side": "L", "d": 4.4, "face": "brake_100"},
    {"s": 4691.0, "side": "R", "d": 2.4, "face": "brake_100"},
    {"s": 4739.0, "side": "L", "d": 4.3, "face": "brake_50"},
    {"s": 4736.0, "side": "R", "d": 1.6, "face": "brake_50"},
    # T16: on the right only, the 100 just past the start of the kerb and the 50 (walk 936-968 s); the 200 and the 150 are the plain ones on posts behind the wall
    {"s": 5071.0, "side": "R", "d": 3.6, "face": "brake_100"},
    {"s": 5120.5, "side": "R", "d": 4.6, "face": "brake_50"},
    # T11, read off pf_055-064 one by one: the 200 only as a tall sign on the right fence (walk), no 150 on the right (the link road's mouth), the 100 just past its tip, the 50 behind the drain
    {"s": 2979.2, "side": "L", "d": 1.95, "face": "brake_150"},
    {"s": 3025.0, "side": "L", "d": 3.1, "face": "brake_100"},
    {"s": 3027.5, "side": "R", "d": 3.35, "face": "brake_100"},
    {"s": 3075.0, "side": "L", "d": 3.1, "face": "brake_50"},
    {"s": 3070.0, "side": "R", "d": 2.8, "face": "brake_50"},
]

UPRIGHT = [
    (297.0, "brake_up200"),
    (348.5, "brake_up150"),
    (403.4, "brake_up100"),
    (449.0, "brake_up50"),
]  # the same distances again, tall white signs with the figures one above the other, on the left fence (track walk 24-45 s)
# the same tall signs at the other stops, on the wall's own fence (walk 236-256, 564, 836-892 s), and at T16 plain boards on posts behind the right wall (932-964 s): lap s, face, wall, side, on its own posts
MORE = [
    (1424.0, "brake_up150", "L03_T5", "L", 0),
    (1473.5, "brake_up100", "L04_T6_brake", "L", 0),
    (1523.5, "brake_up50", "L04_T6_brake", "L", 0),
    (2931.0, "brake_up200", "R20_T11_a_2", "R", 0),
    (3066.0, "brake_up50", "R21_T11_b", "R", 0),
    (4488.0, "brake_up300", "L33_T14", "L", 0),
    (4588.0, "brake_up200", "L33_T14_2", "L", 0),
    (4639.0, "brake_up150", "L33_T14_2", "L", 0),
    (4691.5, "brake_up100", "L33_T14_3", "L", 0),
    (4738.5, "brake_up50", "L33_T14_3", "L", 0),
    (4965.5, "brake_200", "R33_T15", "R", 1),
    (5014.0, "brake_150", "R33_T15_2", "R", 1),
    (5070.0, "brake_100", "R33b_T15", "R", 1),
    (5118.0, "brake_50", "R33b_T15_3", "R", 1),
]


def place():
    """[(face, bottom-centre xyz glTF, unit vector the face looks along (towards the oncoming cars), glTF)]"""
    import ground as GND, frame as FR

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    out = []
    for b in BOARDS:
        i = int(np.argmin(np.abs(S - b["s"])))
        n = L[i] / np.linalg.norm(L[i])
        sg = 1.0 if b["side"] == "L" else -1.0
        p = C[i] + sg * n * (W[i] / 2 + b["d"])
        t = C[min(i + 1, len(C) - 1)] - C[max(i - 1, 0)]
        pm, tm = FR.to_m(p[None])[0], FR.to_m(np.array([C[i] + t]))[0] - FR.to_m(C[i][None])[0]
        tm /= np.linalg.norm(tm)
        h = float(FR.height(pm[None])[0])
        out.append((b["face"], np.array([pm[0], h, -pm[1]]), np.array([-tm[0], 0.0, tm[1]])))
    return out


def _quad(acc, key, c, r, f, w, z0, z1, uv=True):
    a, b = c - r * (w / 2), c + r * (w / 2)
    V = np.array([a + UP * z0, b + UP * z0, b + UP * z1, a + UP * z1])
    N = np.array([f] * 4)
    UV = np.array([(0, 1), (1, 1), (1, 0), (0, 0)], float) if uv else np.array([(0, 0), (1, 0), (1, 1), (0, 1)], float)
    F = np.array([[0, 1, 2], [0, 2, 3]])
    tri = V[F]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    bad = (fn @ f) < 0
    F[bad] = F[bad][:, [0, 2, 1]]
    acc.add(key, V, N, UV, F)


def emit_pit(acc):
    """the pit lane's 80 board on the right of the first line, the exit light on the left of the last one, at the end of the pit wall"""
    from marshal_posts import _box
    import markings as MK, frame as FR

    N = json.loads((V2 / "out/roads2d.json").read_text())
    P = np.array(N["roads"]["PIT"]["centre"])
    W = np.array(N["roads"]["PIT"]["width"], float)
    S = MK._arclen(P)
    for s, right in zip(MK.limit_s(N), (1.0, -1.0)):
        c = np.array([np.interp(s, S, P[:, j]) for j in (0, 1)])
        t = np.array([np.interp(s + 1, S, P[:, j]) for j in (0, 1)]) - c
        t /= np.linalg.norm(t)
        p = c + np.array([t[1], -t[0]]) * right * (float(np.interp(s, S, W)) / 2 + (0.65 if right > 0 else 0.55))
        a, b = FR.to_m(np.array([p, p + t]))
        u = b - a
        h = float(FR.height(a[None])[0])
        c = np.array([a[0], h - 0.05, -a[1]])
        f = np.array([-u[0], 0.0, u[1]])
        f /= np.linalg.norm(f)
        r = np.cross(UP, f)
        if right > 0:
            _box(acc, "brk_foam", c, f, r, 0.72, 0.10, 1.05)
            _quad(acc, "brk_brake_limit80", c + f * 0.055, r, f, 0.70, 0.06, 1.03)
        else:
            _box(acc, "marshal_pit_white", c, f, r, 0.10, 0.10, 2.45)
            _box(acc, "marshal_pit_white", c, f, r, 0.45, 0.45, 0.10)
            for x in (-0.19, 0.19):
                _box(acc, "marshal_pit_body", c + r * x + UP * 1.55, f, r, 0.32, 0.22, 0.98)
                for z in (1.66, 1.96, 2.26):
                    _box(
                        acc,
                        "marshal_pit_lamp" if z < 1.7 and x > 0 else "marshal_pit_screen",
                        c + r * x + f * 0.115 + UP * z,
                        f,
                        r,
                        0.18,
                        0.03,
                        0.18,
                    )


def emit(acc):
    emit_pit(acc)
    from marshal_posts import _box
    from gantries import _face

    for b_, (face, c, f) in zip(BOARDS, place()):
        r = np.cross(UP, f)
        r /= np.linalg.norm(r)  # the viewer's right (the viewer looks along -f)
        c = c - UP * 0.05  # feet sunk 5 cm into the ground
        _box(
            acc, "brk_foam", c, f, r, 1.50, 0.24, 0.90
        )  # a solid foam box standing on the grass, 1.5 x 0.85 m (pole lap s 430, 1460, 2920, 3010, 4570)
        _quad(acc, f"brk_{face}", c + f * 0.125, r, f, 1.49, 0.055, 0.895)
        th = (
            "lemon-d" if 4500 < b_["s"] < 4800 else "plum-p" if b_["s"] < 600 else None
        )  # their backs carry the same print as the walls beside them (helicopter, race lap 1: T14 yellow, T1 dark red)
        if th:
            _face(acc, f"board_theme_{th}", c + r * 0.745 - f * 0.125, c - r * 0.745 - f * 0.125, 0.055, 0.895, -f)
    _more(acc)
    for s, face in UPRIGHT:
        own = 400 < s < 412  # the opening for the service road: the 100 stands on its own post behind the start of T1's wall
        c, f, r = fence_point(s, 0.45 if own else 0.16 if s < 400 else -0.14)
        if own:
            _box(acc, "brk_steel", c - f * 0.06, f, r, 0.09, 0.09, 3.36)
            _box(acc, "brk_steel", c - f * 0.06, f, r, 0.42, 0.42, 0.06)
        _box(acc, "brk_foam", c + UP * 1.72, f, r, 0.78, 0.05, 1.60)
        _quad(acc, f"brk_{face}", c + f * 0.03, r, f, 0.775, 1.725, 3.315)


def _more(acc):
    from marshal_posts import _box

    B = {q["id"]: q for q in json.loads((V2 / "out/barrier_lines.json").read_text())}
    R = {q["id"]: q for q in json.loads((V2 / "barriers.json").read_text())["runs"]}
    for s, face, wall, side, own in MORE:
        q = R.get(wall, {})
        back = q.get("tyre_depth", 1.29) + q.get("gap", 0.5) if q.get("type", "").startswith("tyre") else q.get("fence_gap", 0.0)
        c, f, r = fence_point(
            s,
            max(0.75, back + 0.35 if q.get("type", "").startswith("tyre") else 0.0) if own else back - 0.12,
            [B[wall]],
            -1.0 if side == "R" else 1.0,
        )
        if own:
            for k in (-0.55, 0.55):
                _box(acc, "brk_steel", c - f * 0.05 + r * k, f, r, 0.07, 0.07, 3.05)
            _box(acc, "brk_foam", c + UP * 2.15, f, r, 1.50, 0.05, 0.86)
            _quad(acc, f"brk_{face}", c + f * 0.03, r, f, 1.49, 2.155, 3.005)
        else:
            _box(acc, "brk_foam", c + UP * 1.32, f, r, 0.78, 0.05, 1.60)
            _quad(acc, f"brk_{face}", c + f * 0.03, r, f, 0.775, 1.325, 2.915)
            4480 < s < 4800 and _quad(acc, "brk_yellow", c - f * 0.028, -r, -f, 0.77, 1.33, 2.91)


def fence_point(s, out=0.16, walls=None, side=1.0):
    """a place on the left wall's fence at lap s, on the track side of its posts: (ground point, direction towards the cars that come, the viewer's right)"""
    import ground as GND, frame as FR

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    i = int(np.argmin(np.abs(S - s)))
    n = side * L[i] / np.linalg.norm(L[i])
    B = (
        [np.array(q["pts"], float) for q in walls]
        if walls
        else [
            np.array(q["pts"], float)
            for q in json.loads((V2 / "out/barrier_lines.json").read_text())
            if q["id"] in (("T1_stand",) if 400 < s < 412 else ("MS_left", "MS_left_grey", "T1_stand_fence"))
        ]
    )
    m0, m1 = FR.to_m(np.array([C[i], C[i] + n]))
    u = (m1 - m0) / np.linalg.norm(m1 - m0)
    best = None
    for q in B:
        for a, b in zip(q[:-1], q[1:]):
            p, d = np.array([a[0], -a[2]]), np.array([b[0] - a[0], -(b[2] - a[2])])
            det = u[0] * -d[1] + d[0] * u[1]
            if abs(det) < 1e-9:
                continue
            e = p - m0
            k = (e[0] * -d[1] + d[0] * e[1]) / det
            w = (u[0] * e[1] - u[1] * e[0]) / det
            if -0.01 <= w <= 1.01 and 2 < k < 40 and (best is None or k < best[0]):
                best = (k, a[1] + (b[1] - a[1]) * w)
    q = m0 + u * (best[0] + out)
    f = np.array([-u[1], 0.0, -u[0]])
    t = FR.to_m(np.array([C[i - 1]]))[0] - m0
    if f[0] * t[0] - f[2] * t[1] < 0:
        f = -f
    return np.array([q[0], best[1], -q[1]]), f, np.cross(UP, f)
