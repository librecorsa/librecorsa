"""Trackside boards, one design per stretch: each real wall carries ONE mark, repeated at an even spacing, in
one lettering. A theme here takes a stretch's backing colour, weight, letter spacing and rhythm; the words are only LibreCorsa
and Shanghai International Circuit, the marks only LibreCorsa's own badge. No sponsor's name, logo or device is drawn.

The words are set once in open fonts (SIL OFL: Bree Serif, Jost, Montserrat, Archivo, Marcellus, Nunito, Saira, Kanit,
Mr Dafoe, Inter, Noto Sans SC) and kept as outlines in brand_words.json: artwork, no font file ships.

    python3 board_themes.py FONT_DIR        sets the words again (only needed when WORDS changes)
"""

import json, sys
from pathlib import Path

V2 = Path(__file__).resolve().parent
CACHE = V2 / "brand_words.json"
NOTO = V2 / "out/scans/NotoSansSC-wght.ttf"
# word key: (text, font file, axes, letter spacing in em)
WORDS = {
    "serif": ("LibreCorsa", "zilla.ttf", {}, 0.0),
    "serif_sh": ("Shanghai", "zilla.ttf", {}, 0.0),
    "serif_shcaps": ("SHANGHAI", "zilla.ttf", {}, 0.01),
    "wide": ("LIBRECORSA", "archb.ttf", {"wdth": 118, "wght": 800}, 0.0),
    "sans": ("LibreCorsa", "inter.ttf", {"opsz": 32, "wght": 700}, -0.02),
    "script": ("Shanghai", "dafoe.ttf", {}, 0.0),
    "futura": ("LIBRECORSA", "jost.ttf", {"wght": 500}, 0.09),
    "round": ("librecorsa", "nunito.ttf", {"wght": 900}, -0.01),
    "racing": ("LIBRECORSA", "saira.ttf", {"wdth": 125, "wght": 800}, 0.0),
    "light": ("librecorsa", "mont.ttf", {"wght": 500}, -0.01),
    "caps": ("LIBRECORSA", "marc.ttf", {}, 0.02),
    "heavy": ("LIBRECORSA", "kanit.ttf", {}, 0.0),
    "airy": ("SHANGHAI CIRCUIT", "marc.ttf", {}, 0.015),
    "block": ("SHANGHAI CIRCUIT", "archb.ttf", {"wdth": 125, "wght": 900}, 0.01),
    "medium": ("LibreCorsa", "inter.ttf", {"opsz": 32, "wght": 600}, -0.01),
    "zh_sh": ("上海", "@noto", {"wght": 700}, 0.02),
    "libre": ("LIBRE", "archb.ttf", {"wdth": 118, "wght": 900}, 0.0),
    "corsa": ("CORSA", "archb.ttf", {"wdth": 118, "wght": 900}, 0.0),
    "sans_sh": ("Shanghai", "inter.ttf", {"opsz": 32, "wght": 600}, -0.01),
    "sans_sic1": ("Shanghai International", "inter.ttf", {"opsz": 32, "wght": 600}, -0.01),
    "sans_sic2": ("Circuit", "inter.ttf", {"opsz": 32, "wght": 600}, -0.01),
    "sh_bold": ("SHANGHAI", "archb.ttf", {"wdth": 110, "wght": 800}, 0.0),
    "stretch_name": ("SHANGHAI INTERNATIONAL CIRCUIT", "archb.ttf", {"wdth": 110, "wght": 800}, 0.01),
}


def set_words(font_dir):
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
    from fontTools.pens.svgPathPen import SVGPathPen
    from fontTools.pens.transformPen import TransformPen
    from fontTools.pens.boundsPen import BoundsPen

    out = {}
    for k, (text, ff, ax, sp) in WORDS.items():
        f = TTFont(NOTO if ff == "@noto" else Path(font_dir) / ff)
        if ax and "fvar" in f:
            f = instancer.instantiateVariableFont(f, {a.axisTag: ax.get(a.axisTag, a.defaultValue) for a in f["fvar"].axes})
        gs, cm, hm = f.getGlyphSet(), f.getBestCmap(), f["hmtx"]
        u = 1000.0 / f["head"].unitsPerEm
        x = 0.0
        pen = SVGPathPen(gs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
        bp = BoundsPen(gs)
        for ch in text:
            g = cm[ord(ch)]
            for p in (pen, bp):
                gs[g].draw(TransformPen(p, (u, 0, 0, -u, x, 0)))
            x += hm[g][0] * u + sp * 1000
        out[k] = {
            "text": text,
            "d": pen.getCommands(),
            "box": [round(v, 1) for v in bp.bounds],
            "font": f["name"].getDebugName(4),
            "licence": "SIL Open Font License 1.1",
        }
        print(k, text, out[k]["font"], out[k]["box"])
    CACHE.write_text(json.dumps(out, ensure_ascii=False, indent=0))


_W = None


def word(k, cx, cy, h, fill, w=None, extra=""):
    """a word centred on (cx, cy), h px tall over its own ink (or fitted to w px wide); returns (svg, width)"""
    global _W
    if _W is None:
        _W = json.loads(CACHE.read_text())
    x0, y0, x1, y1 = _W[k]["box"]
    s = h / (y1 - y0) if w is None else w / (x1 - x0)
    return (
        f'<path transform="translate({cx - s * (x0 + x1) / 2:.2f} {cy - s * (y0 + y1) / 2:.2f}) scale({s:.5f})" d="{_W[k]["d"]}" fill="{fill}" {extra}/>',
        s * (x1 - x0),
    )


# ---- the designs: (length of one repeat in metres, backing colour for the plain back / ends, artwork(W, H, badge) -> svg body)
def rect(x, y, w, h, c):
    return f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" fill="{c}"/>'


def _row(W, H, items, gap):
    """items [(kind, height share, fill or None, dy)] set in one line with even gaps, centred"""

    def one(it, cx):
        return word(it[0], cx, H * (0.5 + it[3]), H * it[1], it[2])

    ws = [H * it[1] if it[0] == "badge" else one(it, 0)[1] for it in items]
    tot = sum(ws) + gap * H * len(items)
    x = (W - tot) / 2 + gap * H / 2
    g = []
    for it, w in zip(items, ws):
        g.append(BADGE(x, H * (0.5 + it[3]) - w / 2, w) if it[0] == "badge" else one(it, x + w / 2)[0])
        x += w + gap * H
    return "".join(g)


BADGE = None


def greenblue(W, H, l=0.56):  # main straight, T1, T16: a green half, a blue half, the badge on the join (tour film 684-690)
    x = W * l
    r = H * 0.36
    return (
        '<defs><linearGradient id="hg" x1="0" x2="1"><stop offset="0" stop-color="#0C6A36"/><stop offset="1" stop-color="#138648"/></linearGradient><linearGradient id="hb" x1="0" x2="1"><stop offset="0" stop-color="#2348A6"/><stop offset="1" stop-color="#1C3789"/></linearGradient></defs>'
        + rect(0, 0, x + 1, H, "url(#hg)")
        + rect(x, 0, W - x, H, "url(#hb)")
        + word("serif", (x - r) * 0.52, H * 0.5, 0, "#F6F8F5", w=(x - r) * 0.80)[0]
        + BADGE(x - r, H / 2 - r, 2 * r)
        + word("sans_sh", x + r + (W - x - r) * 0.47, H * 0.5, 0, "#F6F8F5", w=(W - x - r) * 0.66)[0]
    )


def redplum(W, H):  # the whole main straight and T1 (track walk 2024): a red field with the name, a plum field with the city's name in red
    a = W * 0.605
    return (
        rect(0, 0, a + 1, H, "#F23442")
        + rect(a, 0, W - a, H, "#78295A")
        + word("sans", a * 0.5, H * 0.5, 0, "#FCFAF8", w=a * 0.90)[0]
        + word("zh_sh", a + (W - a) * 0.5, H * 0.5, H * 0.80, "#FF4648")[0]
    )


def golden(W, H, c="#0F7F49"):  # the pit exit's right side (24-39 s of the walk): deep green, the badge over the name in gold
    return (
        rect(0, 0, W, H, c)
        + BADGE(W / 2 - H * 0.235, H * 0.06, H * 0.47)
        + word("serif", W / 2, H * 0.755, 0, "#FFEA2A", w=W * 0.86, extra=bold("#FFEA2A", 14))[0]
    )


def led(W, H):  # the long screen over the start: dark panels with thin seams, the circuit's name in amber, one row of small lights
    g = rect(0, 0, W, H, "#0E1220")
    n = 25
    for k in range(n):
        for j in (0, 1):
            g += rect(W * k / n + 1, H * j / 2 + 1, W / n - 2, H / 2 - 2, ("#141A2E", "#17162C", "#10202C", "#191829")[(k * 7 + j * 5) % 4])
    return (
        g
        + word("stretch_name", W * 0.44, H * 0.48, H * 0.44, "#F2B62C")[0]
        + word("zh_sh", W * 0.875, H * 0.48, H * 0.56, "#F4F4F0")[0]
        + rect(W * 0.02, H * 0.90, W * 0.96, H * 0.03, "#2C9A8E")
    )


def startback(
    W, H
):  # the start gantry seen from T1 (practice 2024 from the air): plum cloth, a red panel with the name at both ends, the circuit's name in white between them
    b = W * 0.175
    return (
        rect(0, 0, W, H, "#4A1B3C")
        + "".join(rect(x, 0, b, H, "#D92636") + word("sans", x + b / 2, H * 0.5, 0, "#FCFAF8", w=b * 0.78)[0] for x in (0, W - b))
        + word("block", W * 0.5, H * 0.5, 0, "#F4F0F2", w=W * 0.36)[0]
    )


def blackrow(W, H):
    return rect(0, 0, W, H, "#0C0D10") + _row(W, H, [("badge", 0.64, None, 0.0), ("wide", 0.40, "#F5F6F7", 0.0)], 0.30)


def blacktag(W, H):  # outside T1 and T2 (2024): the city's name as a tag, white on black, a red and violet glow behind its start
    x = W * 0.135
    h = H * 0.46
    y = H * 0.52
    k = h / 100.0
    bar = lambda a, b, c, d: (
        f'<path d="M{x + a * k:.1f} {y - b * k:.1f} L{x + c * k:.1f} {y - d * k:.1f}" stroke="#F5F6F7" stroke-width="{17 * k:.1f}"/>'
    )
    g = '<defs><radialGradient id="t1"><stop offset="0" stop-color="#E3261C"/><stop offset="0.55" stop-color="#C2203A" stop-opacity="0.75"/><stop offset="1" stop-color="#8A1F66" stop-opacity="0"/></radialGradient><radialGradient id="t2"><stop offset="0" stop-color="#5A35B8"/><stop offset="0.6" stop-color="#4A2C9C" stop-opacity="0.6"/><stop offset="1" stop-color="#2A1C60" stop-opacity="0"/></radialGradient></defs>'
    g = (
        rect(0, 0, W, H, "#0C0D10")
        + g
        + f'<ellipse cx="{W * 0.40:.0f}" cy="{H * 0.40:.0f}" rx="{W * 0.15:.0f}" ry="{H * 0.62:.0f}" fill="url(#t2)"/><ellipse cx="{W * 0.27:.0f}" cy="{H * 0.62:.0f}" rx="{W * 0.15:.0f}" ry="{H * 0.62:.0f}" fill="url(#t1)"/>'
    )
    return (
        g
        + bar(-26, -50, -10, 50)
        + bar(12, -50, 28, 50)
        + bar(-48, -20, 40, -20)
        + bar(-42, 20, 46, 20)
        + word("sh_bold", W * 0.60, y, 0, "#F5F6F7", w=W * 0.73)[0]
    )


def blackscript(W, H):
    return rect(0, 0, W, H, "#0D0E11") + _row(
        W, H, [("badge", 0.56, None, 0.0), ("sans", 0.34, "#F3F4F5", 0.0), ("script", 0.66, "#E9F01E", 0.0)], 0.95
    )


def cobalt(W, H):
    return rect(0, 0, W, H, "#2C3A94") + _row(
        W, H, [("futura", 0.42, "#F6F3E4", 0.0), ("badge", 0.56, None, 0.0)], 1.0
    )  # the brighter blue wall out of T3 (pd_049-057)


def indigo(W, H):
    return rect(0, 0, W, H, "#232C5E") + _row(W, H, [("futura", 0.38, "#F2EFE6", 0.0), ("badge", 0.56, None, 0.0)], 1.0)


def greensky(W, H):
    return (
        rect(0, 0, W / 2, H, "#1CAF62")
        + rect(W / 2, 0, W / 2, H, "#268DE2")
        + word("round", W * 0.25, H * 0.5, H * 0.66, "#F4F8F6")[0]
        + word("round", W * 0.75, H * 0.5, H * 0.66, "#F4F8F6")[0]
    )


def greenblend(
    W, H, a=0.36, b=0.70, k=0.46
):  # the gantry out of T7 (walk 372-384 s): green at the leg, running over into blue, the name twice
    return (
        '<defs><linearGradient id="gb" x1="0" x2="1"><stop offset="0" stop-color="#0E8A55"/><stop offset="0.30" stop-color="#12955F"/><stop offset="0.72" stop-color="#2A7ADB"/><stop offset="1" stop-color="#2A72D6"/></linearGradient></defs>'
        + rect(0, 0, W, H, "url(#gb)")
        + word("round", W * a, H * 0.5, H * k, "#F4F8F6")[0]
        + word("round", W * b, H * 0.5, H * k, "#F4F8F6")[0]
    )


def deepgreen(W, H):
    return rect(0, 0, W, H, "#0B7E4A") + _row(
        W, H, [("badge", 0.60, None, 0.0), ("heavy", 0.46, "#F6F8F6", 0.0)], 0.42
    )  # T15's inside (walk 916-956 s)


def evergreen(W, H):
    return rect(0, 0, W, H, "#0C9254") + _row(
        W, H, [("badge", 0.66, None, 0.0), ("block", 0.36, "#F8FAF8", 0.0)], 0.42
    )  # the gantry after it and the board on the grass: one line, large (936-966 s)


def lemon(W, H):  # T12 to T14 (walk 616-900 s): warm yellow, the name in red, leaning
    return (
        rect(0, 0, W, H, "#FFCE0C")
        + f'<g transform="translate({W * 0.5:.1f} {H * 0.5:.1f}) skewX(-14) translate({-W * 0.5:.1f} {-H * 0.5:.1f})">'
        + word("racing", W / 2, H / 2, 0, "#D0101C", w=W * 0.60)[0]
        + "</g>"
    )


def slate(W, H):
    return rect(0, 0, W, H, "#18202C") + _row(W, H, [("badge", 0.60, None, 0.0), ("medium", 0.36, "#F3F5F7", 0.0)], 0.34)


def royal(W, H):
    return rect(0, 0, W, H, "#2A48A0") + _row(W, H, [("badge", 0.52, None, 0.0), ("light", 0.54, "#F2F5FA", 0.0)], 0.26)


def white(W, H):  # T9: white boards, blue over red, two short words (tour film 378)
    g = rect(0, 0, W, H, "#F1F2F4")
    for k in (0, 1):
        x = W * (0.25 + 0.5 * k)
        g += (
            word("libre", x, H * 0.29, 0, "#1B4FA8", w=W * 0.36)[0]
            + rect(x - W * 0.20, H * 0.52, W * 0.40, H * 0.36, "#D3222C")
            + word("corsa", x, H * 0.70, 0, "#F8F8F8", w=W * 0.33)[0]
        )
    return g


def navy(W, H):
    return (
        rect(0, 0, W, H, "#16233F")
        + BADGE(W * 0.035, H * 0.15, H * 0.70)
        + word("caps", W * 0.592, H * 0.5, H * 0.46, "#F4F6F8", extra=bold("#F4F6F8", 34))[0]
    )


def red(W, H):
    return rect(0, 0, W, H, "#D3232C") + word("medium", W / 2, H * 0.5, H * 0.46, "#FAF7F7")[0]


def red_zh(W, H):
    b = W * 0.36
    return (
        rect(0, 0, W - b, H, "#E8692A")
        + word("medium", (W - b) / 2, H * 0.5, H * 0.44, "#FAF7F7")[0]
        + rect(W - b, 0, b, H, "#B4528E")
        + word("zh_sh", W - b / 2, H * 0.5, H * 0.66, "#EE5A2C")[0]
    )


def orange(W, H):
    return (
        rect(0, 0, W, H, "#E4611C")
        + word("heavy", W * 0.38, H * 0.5, H * 0.48, "#FAFAF8")[0]
        + word("zh_sh", W * 0.82, H * 0.5, H * 0.44, "#FAFAF8", extra=f"")[0]
    )


def azure(W, H):
    return rect(0, 0, W, H, "#1B86CC") + word("block", W / 2, H / 2, 0, "#F5F8FB", w=W * 0.80)[0]


def yellow(W, H):
    g = rect(0, 0, W, H, "#FDF000") + word("heavy", W * 0.515, H * 0.5, H * 0.60, "#D1131E")[0]
    return g


def bold(c, n):
    return f'stroke="{c}" stroke-width="{n}" stroke-linejoin="round"'  # a thin face drawn a little fatter: printed boards read from far off


def plumlong(W, H, f=0.80):
    s, w = word("airy", 0, 0, H * 0.70, "#F6F2EF", extra=bold("#F6F2EF", 20))
    return (
        rect(0, 0, W, H, "#6C2544") + f'<g transform="translate({W / 2:.1f} {H / 2:.1f}) scale({W * f / w:.4f} 1)">{s}</g>'
    )  # as printed there: letters three quarters of the board high, drawn out along it


def burgundy(W, H, k=0.87):
    return (
        rect(0, 0, W, H, "#6C2544") + word("airy", W / 2, H / 2, 0, "#F6F2EF", w=W * k, extra=bold("#F6F2EF", 26))[0]
    )  # one name after the other with a small gap, the letters half the board's height and more (sprint 2024 from the air, walk 276-380)


def short(name):
    return lambda W, H: rect(0, 0, W, H, BACK[name]) + _row(W, H, [("badge", 0.62, None, 0.0)], 0.3)


def azure_s(W, H):
    return rect(0, 0, W, H, "#1B86CC") + word("sh_bold", W / 2, H / 2, 0, "#F5F8FB", w=W * 0.72)[0]


def wing(W, H):  # the long pill on the wings over the main straight (tour film 666-680)
    x = W * 0.46
    r = H * 0.36
    return greenblue(W, H, 0.46).replace(
        word("sans_sh", x + r + (W - x - r) * 0.47, H * 0.5, 0, "#F6F8F5", w=(W - x - r) * 0.66)[0],
        word("sans_sic1", W * 0.735, H * 0.34, H * 0.26, "#F6F8F5")[0] + word("sans_sic2", W * 0.735, H * 0.70, H * 0.20, "#F6F8F5")[0],
    )


def mural(W, H):
    return (
        rect(0, 0, W, H, "#C81F35")
        + word("zh_sh", W * 0.5, H * 0.36, H * 0.42, "#FAF5F4")[0]
        + word("sh_bold", W * 0.5, H * 0.77, H * 0.15, "#FAF5F4")[0]
    )


THEMES = {
    "redplum": (6.95, "red", redplum),
    "golden": (3.0, "green", golden),
    "goldeng": (3.0, "green", lambda W, H: golden(W, H, "#119A5E")),
    "burgundyg": (13.6, "burgundy", lambda W, H: burgundy(W, H, 0.72)),
    "blacktag": (4.2, "carbon", blacktag),
    "led": (25.0, "carbon", led),
    "startback": (19.2, "burgundy", startback),
    "greenblue": (9.0, "green", greenblue),
    "blackrow": (7.6, "carbon", blackrow),
    "blackscript": (10.6, "carbon", blackscript),
    "indigo": (9.2, "bandnavy", indigo),
    "cobalt": (9.2, "bandblue", cobalt),
    "greensky": (12.2, "emerald", greensky),
    "lemon": (7.6, "lemon", lemon),
    "greenblend": (17.0, "emerald", greenblend),
    "greenwide": (26.4, "emerald", lambda W, H: greenblend(W, H, 0.39, 0.71, 0.52)),
    "deepgreen": (6.4, "emerald", deepgreen),
    "evergreen": (13.4, "emerald", evergreen),
    "slate": (5.6, "carbon", slate),
    "royal": (6.4, "navy", royal),
    "white": (5.6, "white", white),
    "navy": (6.0, "navy", navy),
    "red": (4.6, "red", red),
    "redzh": (6.6, "orange", red_zh),
    "orange": (7.4, "orange", orange),
    "azure": (9.6, "blue", azure),
    "yellow": (7.6, "yellow", yellow),
    "burgundy": (13.4, "burgundy", lambda W, H: plumlong(W, H, 0.83)),
    "burgundyw": (19.8, "burgundy", plumlong),
    "azures": (5.8, "blue", azure_s),
    "wing": (10.7, "green", wing),
    "mural": (3.6, "red", mural),
}
BACK = {
    "burgundyw": "#6C2544",
    "redplum": "#F23442",
    "golden": "#0F7F49",
    "goldeng": "#119A5E",
    "burgundyg": "#6C2544",
    "blacktag": "#0C0D10",
    "led": "#141619",
    "startback": "#4A1B3C",
    "greenblue": "#0E6A3E",
    "blackrow": "#0C0D10",
    "blackscript": "#0D0E11",
    "indigo": "#232C5E",
    "cobalt": "#2C3A94",
    "greensky": "#1CAF62",
    "greenblend": "#0E8A55",
    "greenwide": "#0E8A55",
    "deepgreen": "#0B7E4A",
    "evergreen": "#0C9254",
    "lemon": "#FFC90D",
    "slate": "#18202C",
    "royal": "#2A48A0",
    "white": "#F1F2F4",
    "navy": "#16233F",
    "red": "#D3232C",
    "redzh": "#E8692A",
    "orange": "#E4611C",
    "azure": "#1B86CC",
    "yellow": "#FAEE00",
    "burgundy": "#6C2544",
}


# the free-standing panels on the grass (walk 2024): one name on each, w x h metres, drawn for that shape
def _one(c, k, ink, f, lean=0):
    def draw(W, H):
        t = word(k, W / 2, H / 2, 0, ink, w=W * f)[0]
        return rect(0, 0, W, H, c) + (
            f'<g transform="translate({W / 2:.1f} {H / 2:.1f}) skewX({-lean}) translate({-W / 2:.1f} {-H / 2:.1f})">{t}</g>' if lean else t
        )

    return draw


def drs(W, H):  # the white sign where the wing may open (walk 756 s, both sides)
    h = H * 0.50
    y = (H - h) / 2
    b = h * 0.23
    w = h * 0.80
    x = W / 2 - 1.5 * w - h * 0.14
    g = h * 0.14 + w
    k = f'fill="none" stroke="#15171A" stroke-width="{b:.1f}"'
    q = b / 2
    r = h * 0.27
    D = lambda x: (
        f'<path {k} d="M{x + q:.1f} {y + q:.1f}H{x + w - r - q:.1f}A{r:.1f} {r:.1f} 0 0 1 {x + w - q:.1f} {y + q + r:.1f}V{y + h - q - r:.1f}A{r:.1f} {r:.1f} 0 0 1 {x + w - r - q:.1f} {y + h - q:.1f}H{x + q:.1f}Z"/>'
    )
    m = y + h * 0.54
    c = (m - y - q) / 2
    R = lambda x: (
        f'<path {k} d="M{x + q:.1f} {y + h:.1f}V{y + q:.1f}H{x + w - c - q:.1f}A{c:.1f} {c:.1f} 0 0 1 {x + w - c - q:.1f} {m:.1f}H{x + q:.1f}M{x + w * 0.52:.1f} {m:.1f}L{x + w - q * 0.9:.1f} {y + h:.1f}"/>'
    )
    n = y + h / 2
    e = (n - y - q) / 2
    S = lambda x: (
        f'<path {k} d="M{x + w - q * 0.6:.1f} {y + q + h * 0.06:.1f}Q{x + w * 0.7:.1f} {y + q:.1f} {x + q + e:.1f} {y + q:.1f}A{e:.1f} {e:.1f} 0 0 0 {x + q + e:.1f} {n:.1f}H{x + w - q - e:.1f}A{e:.1f} {e:.1f} 0 0 1 {x + w - q - e:.1f} {y + h - q:.1f}Q{x + w * 0.3:.1f} {y + h - q:.1f} {x + q * 0.6:.1f} {y + h - q - h * 0.06:.1f}"/>'
    )
    return rect(0, 0, W, H, "#F4F5F4") + D(x) + R(x + g) + S(x + 2 * g)


def plum(
    W, H
):  # the low two-sided boards on the grass before T1 (2024 helicopter shot of the pit exit): dark plum, the name on a red label to the left
    a = W * 0.60
    return (
        rect(0, 0, W, H, "#5A2140")
        + rect(W * 0.05, H * 0.24, a, H * 0.50, "#D8223A")
        + word("sans", W * 0.05 + a / 2, H * 0.49, 0, "#FCFAF8", w=a * 0.84)[0]
        + rect(W * 0.71, H * 0.44, W * 0.22, H * 0.10, "#8A3A55")
    )


PANEL_ART = {
    "plum-p": (1.75, 0.72, "carbon", plum),
    "burgundy-p": (5.7, 1.15, "carbon", lambda W, H: burgundy(W, H, 0.86)),
    "lemon-p": (5.4, 1.1, "yellow", _one("#FFC90D", "racing", "#D0101C", 0.72, 14)),
    "lemon-d": (1.49, 0.84, "yellow", _one("#FFC90D", "racing", "#D0101C", 0.84, 14)),
    "pzero-p": (5.4, 1.1, "carbon", _one("#0E0F11", "heavy", "#F3E215", 0.70, 8)),
    "navy-p": (1.8, 0.9, "navy", _one("#14284F", "wide", "#F1F3F6", 0.84)),
    "sky-p": (
        5.2,
        1.1,
        "blue",
        lambda W, H: _one("url(#gp)", "round", "#F4F8F6", 0.72)(W, H).replace(
            "<rect",
            '<defs><linearGradient id="gp" x1="0" x2="1"><stop offset="0.25" stop-color="#12995F"/><stop offset="1" stop-color="#2A7ADB"/></linearGradient></defs><rect',
            1,
        ),
    ),
    "drs-p": (1.2, 0.6, "white", drs),
    "evergreen-p": (
        5.0,
        1.2,
        "green",
        lambda W, H: (
            rect(0, 0, W, H, "#0C9254")
            + BADGE(W * 0.04, H * 0.18, H * 0.64)
            + word("block", W * 0.60, H * 0.5, 0, "#F8FAF8", w=W * 0.72)[0]
        ),
    ),
}
THEMES.update({k: (1.19 * w / h, c, f) for k, (w, h, c, f) in PANEL_ART.items()})
THEMES.update({f"{k}-b": (2.4, THEMES[k][1], short(k)) for k in BACK if k not in ("led", "startback", "greenwide")})
# which design a wall carries: the old colour names of barriers.json -> theme, then the walls that differ
_COL = {
    "bandblue": "cobalt",
    "bandnavy": "indigo",
    "cyan": "greensky",
    "emerald": "greensky",
    "lemon": "lemon",
    "carbon": "slate",
    "blue": "royal",
    "navy": "navy",
    "slate": "navy",
    "white": "white",
    "black": "blackscript",
    "burgundy": "burgundy",
    "red": "red",
    "azure": "azure",
    "yellow": "yellow",
    "orange": "orange",
    "green": "greenblue",
    "purple": "burgundy",
}
_RUN = (
    ("T4_nose_3", "golden"),
    ("T4_nose", "plain_green"),
    ("X0_t3link", "golden"),
    ("R02_T4_b", "golden"),
    ("R03_T4_c", "golden"),
    ("T1_outer_1b", "redplum"),
    ("T1_outer_1", "blacktag"),
    ("T1_outer_2", "blacktag"),
    ("T1_outer", "golden"),
    ("T1_lawn_east", "golden"),
    ("T2_out_1", "blacktag"),
    ("T2_out_", "golden"),
    ("T2_ring", "golden"),
    ("T3_in", "golden"),  # T1-T3 as in the 2024 walk, helicopter shots and pole lap
    ("MS_exit_R_a", "golden"),
    ("MS_exit_R_b", "blackrow"),
    # the rest of the lap, wall by wall, from the 2024 walk (seconds of the film behind each)
    ("L01", "golden"),
    ("L02", "golden"),
    ("L03", "golden"),
    ("L04", "golden"),
    ("L05", "greensky"),
    ("L06", "greensky"),
    ("L07_T6_top_2", "blacktag"),
    ("L07_T6_top_3", "blacktag"),
    ("L07_T6_top_4", "burgundy"),
    ("L07_T6_top_g", "plain_green"),
    ("L07", "greensky"),  # 210-276
    ("L08", "burgundyw"),
    ("L09", "burgundyw"),
    ("L10", "greensky"),
    ("L11", "greensky"),
    ("L12", "greensky"),
    ("L13", "burgundyw"),
    ("L14_T8_a0", "blacktag"),
    ("L14", "navy"),
    ("L15_T8_b", "navy"),
    ("L16", "navy"),
    ("L17b", "blacktag"),
    ("L17", "navy"),  # 276-468
    ("L18", "yellow"),
    ("L19", "yellow"),
    ("L20", "yellow"),
    ("L21_T11_T12~2", "blacktag"),
    ("L21_T11_T12~3", "plain_green"),
    ("L21", "yellow"),
    ("L22", "blacktag"),
    ("L23_T13_a_2", "lemon"),
    ("L23_T13_a_3", "lemon"),
    ("L23", "blacktag"),
    ("L24_T13_b_", "blacktag"),
    ("L24", "lemon"),
    ("L25", "lemon"),
    ("L26_T13_d~2", "blacktag"),
    ("L26_T13_d~3", "blacktag"),
    ("L26", "lemon"),
    ("L27", "plain_green"),  # 472-700
    ("L31", "plain_green"),
    ("L28_BS_a2", None),
    ("L28", "lemon"),
    ("L33", "lemon"),
    ("L34_T14_end~2", "lemon"),
    ("L34", "plain_green"),
    ("L35_T14_back~2", "greenblue"),
    ("L35_T14_back~3", "plain_green"),
    ("L35_T14_back_2", "plain_green"),
    ("L35", "blacktag"),
    ("L36", "greenblue"),
    ("L37_T15~2", "greenblue"),
    ("L37_T15_2", "greenblue"),
    ("L37", "plain_green"),
    ("L38_T16_2", "redplum"),
    ("L38_T16_c~2", "redplum"),
    ("L38", "greenblue"),  # 705-972
    ("R04", "greensky"),
    ("R05", "greensky"),
    ("R07", "burgundyw"),
    ("X1", "burgundyw"),
    ("R08_0", "plain_green"),
    ("R08", "burgundyw"),
    ("R09_T8_b_2", "greensky"),
    ("R10", "greensky"),
    ("R11_T8_d_2", None),
    ("R11", "greensky"),
    ("R12", "navy"),
    ("R13", "navy"),
    ("R14", "navy"),
    ("X2_westlong_b", "blacktag"),
    ("X2", "navy"),
    ("R15", "blacktag"),
    ("R16", "yellow"),
    ("X3", "yellow"),
    ("R17_T10_link_2", "plain_green"),
    ("R17", "yellow"),  # 300-464
    ("R18", "yellow"),
    ("R19", "yellow"),
    ("R20", "yellow"),
    ("X4", "yellow"),
    ("R21", "yellow"),
    ("R22", "blacktag"),
    ("R23", "blacktag"),
    ("R24_T12_a~2", "yellow"),
    ("R24_T12_a_2", "yellow"),
    ("R24_T12_a", "plain_green"),
    ("R24", "yellow"),
    ("R25", "yellow"),
    ("R26", "blacktag"),  # 468-592
    ("R30_T14_a_4", "lemon"),
    ("R31", "lemon"),
    ("R32_", "deepgreen"),
    ("R32b_T15_nose_2", None),
    ("R32b_T15_end", "plain_green"),
    ("R32b", "deepgreen"),
    ("R33_T15_2", "deepgreen"),
    ("R33_", "deepgreen"),
    ("R33b", "greenblue"),
    ("R34_T16_2", "blacktag"),
    ("R34_T16_4", "redplum"),
    ("R34_T16_5", "redplum"),
    ("R34", "greenblue"),
    ("X9_pit", "blacktag"),
    ("R35_T16_out~2", "redplum"),
    ("R35_T16_out_", "redplum"),
    ("R35_T16_out", "plain_green"),
    ("R35", "redplum"),
    ("PE_left", "burgundy"),
    ("PE_right", "redplum"),
    ("PE_", "redplum"),
)  # 836-988


def of(rid, designs):
    """the theme list of a run ([] for none; plain faces stay plain)"""
    if not designs:
        return designs
    kind, col = designs[0].rsplit("_", 1)
    two = {d.rsplit("_", 1)[1] for d in designs}
    for p, t in _RUN:
        if rid.startswith(p):
            if t is None:
                break
            return [t if t[:5] == "plain" else f"theme_{t}"]
    if kind == "plain":
        return designs
    if "rose" in two:
        return ["theme_redzh"]
    if two == {"green", "blue"}:
        return ["theme_redplum"]
    return [f"theme_{_COL[col]}"] if col in _COL else designs


PX_H = 256  # board face px over 1.19 m: letters sharp at 3 m, and half the bytes of the old set


def art(name, badge, defs, h=1.19, L=None):
    """the whole board as SVG; its seams (a thin shadow at each join) keep long walls from looking like one printed strip"""
    global BADGE
    BADGE = badge
    ln = L or THEMES[name][0]
    H = 512
    W = int(round(H * ln / h))
    body = THEMES[name][2](W, H)
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{defs}{body}<rect x="0" y="0" width="3" height="{H}" fill="#000" opacity="0.35"/><rect x="0" y="{H - 10}" width="{W}" height="10" fill="#000" opacity="0.18"/></svg>'


if __name__ == "__main__":
    set_words(sys.argv[1])
