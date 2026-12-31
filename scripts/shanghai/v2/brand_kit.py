"""The circuit's trackside branding, generated: LibreCorsa only (the official logo artwork from public/branding) and the
circuit's own name in English and Chinese. No real sponsors, no F1 marks; each board's backing colour matches the
real board at its spot (palette below), never a real logo.

    python3 scripts/shanghai/v2/brand_kit.py [OUTDIR] [--sheet]

Lettering:
- the LibreCorsa wordmark, badge and stripes are the paths of public/branding/librecorsa-logo.svg, used as drawn (only
  their fills change per colourway);
- the circuit name in Chakra Petch Bold Italic (LibreCorsa's display face, src/app/fonts, OFL) and the Chinese name in
  Noto Sans SC Bold (OFL), both turned into outlines here (the text is artwork: no font file ships with the track);
- small print in Geist Mono (LibreCorsa's mono face, src/app/fonts, OFL).
Each board is an SVG rendered to PNG by sharp (node), so the edges are exact at any texture size.
"""

import json, re, subprocess, sys
import numpy as np
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

V2 = Path(__file__).resolve().parent
REPO = V2.parents[2]
OUT = V2 / "out/brand"  # (the command line may name another folder)
FONTS = REPO / "src/app/fonts"
ZH_FONT = V2 / "out/scans/NotoSansSC-wght.ttf"  # only to make the outline file once
ZH_CACHE = V2 / "brand_zh_outline.json"  # the outlines (artwork), kept with the code

NAME_EN, NAME_ZH = "SHANGHAI INTERNATIONAL CIRCUIT", "上海国际赛车场"

# backing colours, matched to the real boards they stand in for (sampled from the 2026 race-weekend footage)
PALETTE = {
    "black": "#0B0C10",
    "carbon": "#11131A",
    "white": "#F5F7FA",
    "navy": "#14204F",
    "blue": "#1F45C8",
    "green": "#0E7A3E",
    "red": "#D21F2B",
    "yellow": "#FFCC00",
    "burgundy": "#8A1A3A",
    "magenta": "#A03A6E",
    "teal": "#00A3A0",
    "purple": "#4B2C8F",
    # (T3-T7 from the 2026 pole onboard) the lemon-yellow boards T6-T7, the cyan + bright
    # green T6-T8, the pale mint wall outside T4-T5
    "lemon": "#E4E21C",
    "cyan": "#22A6D2",
    "emerald": "#13A85A",
    "mint": "#8CCDAC",
    "pale": "#CBD3C8",
    # the royal blue band T2-T6, measured on the 2026 pole pd_053-057 in sun: ~(45, 61, 128)
    "bandblue": "#32429A",
    # the whole lap once more, in the race's own sun: the darker navy T4-T6, the slate boards at T1 and T8-T12, the bright blue T12-T13 and back straight
    "bandnavy": "#232F52",
    "slate": "#2A3340",
    "sage": "#72877F",
    "azure": "#0E86D4",
    "fuchsia": "#B23A74",
    "rose": "#BE3552",
    # (T11 from the 2026 pole onboard pg_001-009) the orange boards on the T11 braking-zone wall
    "orange": "#E86C1E",
    "tecpro": "#F28A12",
}
# run-off paint, read off the 2026 pole onboard (pe_053-065, pf_045, ph_021-029, pg_029): fresher than the boards
PAINT = {
    "yellow": "#F2DA1E",
    "green": "#4AC471",
    "black": "#33383A",
    "ink": "#19283D",
    "white": "#E9EAE4",
    "blue": "#2466C8",
    "royal": "#2A4BB0",
    "red": "#D21F2B",
    "crimson": "#9A4070",
    "magenta": "#B8509A",
    "orange": "#EE5A1E",
    "amber": "#CBA20E",
    "purple": "#5A35A6",
    "cyan": "#2CBEDC",
}
LIGHT = {"white", "yellow", "lemon", "mint", "pale"}  # take the dark colourway

# ---- the official artwork ------------------------------------------------------------------------------------------
LOGO = (REPO / "public/branding/librecorsa-logo.svg").read_text()
_wm = LOGO.index('<g transform="translate(160')
BADGE = LOGO[LOGO.index("</defs>") + 7 : _wm]  # the badge (its own gradients)
DEFS = LOGO[LOGO.index("<defs>") : LOGO.index("</defs>") + 7]
WM_G = re.search(r'<g transform="translate\(160 -2.1\) scale\(0.083\)">(.*?)</g>', LOGO, re.S).group(1)
WM_PATHS = re.findall(r'<path d="([^"]+)" fill="(#[0-9A-F]+)"/>', WM_G)  # [LIBRE, CORSA]
STRIPES = re.findall(r'<polygon points="([^"]+)" fill="(#[0-9A-F]+)"/>', LOGO)
TAGLINE = re.search(r'<path transform="(translate\(284 102.6\) scale\(0.022\))" d="([^"]+)"', LOGO)
WM_BOX = (174.6, 12.4, 845.7, 72.3)  # the letters' extent in logo units (x0 incl. the stripes, cap top, x1, baseline): measured
WM_DEEP = (119.6 - 12.4) / (72.3 - 12.4)  # stripes / tagline bottom, in cap heights


def wordmark(x, y, h, way="dark", stripes=True, tagline=False):
    """the wordmark, LIBRE + CORSA, its cap height ~h px, left edge at x, baseline region from y"""
    s = h / (WM_BOX[3] - WM_BOX[1])
    libre, corsa = {
        "dark": ("#F5F7FA", "#CCFF00"),
        "white": ("#F5F7FA", "#F5F7FA"),
        "black": ("#08090D", "#08090D"),
        "light": ("#08090D", "#08090D"),
    }[way]
    g = [
        f'<g transform="translate({x - WM_BOX[0] * s:.2f} {y - WM_BOX[1] * s:.2f}) scale({s:.5f})">',
        f'<g transform="translate(160 -2.1) scale(0.083)"><path d="{WM_PATHS[0][0]}" fill="{libre}"/><path d="{WM_PATHS[1][0]}" fill="{corsa}"/></g>',
    ]
    if stripes:  # the brand colours (as the on-light logo), mono on a coloured board
        for pts, col in STRIPES:
            g.append(f'<polygon points="{pts}" fill="{col if way in ("dark", "light") else libre}"/>')
    if tagline:
        g.append(f'<path transform="{TAGLINE.group(1)}" d="{TAGLINE.group(2)}" fill="{"#8E96AA" if way == "dark" else libre}"/>')
    g.append("</g>")
    return "".join(g), (WM_BOX[2] - WM_BOX[0]) * s


def badge(x, y, h):
    s = h / 128.0
    return f'<g transform="translate({x:.2f} {y:.2f}) scale({s:.5f})">{BADGE}</g>'


# ---- text as outlines ----------------------------------------------------------------------------------------------
_FONTS = {}


def _font(path, wght=None):
    if (path, wght) not in _FONTS:
        f = TTFont(path)
        if wght is not None and "fvar" in f:
            from fontTools.varLib import instancer

            f = instancer.instantiateVariableFont(f, {"wght": wght})
        _FONTS[(path, wght)] = f
    return _FONTS[(path, wght)]


def text_path(font, text, size, tracking=0.0):
    """SVG path of a line of text, origin at the left of the baseline; returns (d, width px)"""
    gs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
    upm = font["head"].unitsPerEm
    k = size / upm
    x = 0.0
    pen = SVGPathPen(gs)
    for ch in text:
        gn = cmap.get(ord(ch))
        if gn is None:
            x += size * 0.3
            continue
        gs[gn].draw(TransformPen(pen, (k, 0, 0, -k, x, 0)))
        x += hmtx[gn][0] * k + tracking * size
    return pen.getCommands(), x - tracking * size


def zh_outline():
    """the Chinese name as outlines at 1000 units (made once from Noto Sans SC Bold, then read from ZH_CACHE)"""
    if ZH_CACHE.exists():
        return json.loads(ZH_CACHE.read_text())
    d, w = text_path(_font(ZH_FONT, 700), NAME_ZH, 1000.0, 0.04)
    data = {
        "text": NAME_ZH,
        "d": d,
        "width": w,
        "size": 1000.0,
        "source": "Noto Sans SC Bold (SIL Open Font License 1.1), outlines of the circuit's Chinese name",
    }
    ZH_CACHE.write_text(json.dumps(data))
    return data


def zh(x, y, size, fill):
    z = zh_outline()
    k = size / z["size"]
    return f'<path transform="translate({x:.2f} {y:.2f}) scale({k:.5f})" d="{z["d"]}" fill="{fill}"/>', z["width"] * k


CHAKRA = FONTS / "chakra-petch-700-italic.woff2"

# ---- boards --------------------------------------------------------------------------------------------------------
# boards are 4.0 x 1.19 m on the wall (kit_place.py): art at that shape, lettering as big as the board
# allows (the real boards' logos fill ~70-80 % of the height), a faint printed pattern of the badge behind it and a thin
# printed edge line top and bottom, as on the race-weekend boards (busy up close, clean from a distance)
BW, BH = 2048, 610


def svg(w, h, bg, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{DEFS}<rect width="{w}" height="{h}" fill="{bg}"/>{body}</svg>'


def way_for(c):
    return (
        "light"
        if c in LIGHT
        else (
            "dark"
            if c in ("black", "carbon", "navy", "burgundy", "magenta", "fuchsia", "rose", "purple", "bandblue", "bandnavy", "slate")
            else "white"
        )
    )  # white + volt only on dark boards


def _mix(c, ink, f):
    a = [int(PALETTE[c][i : i + 2], 16) for i in (1, 3, 5)]
    b = [int(ink[i : i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * f):02X}" for x, y in zip(a, b))


def dress(c, W, H, body, pattern=True):
    """the board's print around its artwork: a faint diagonal badge pattern (6 % ink) and edge lines (top, bottom)"""
    ink = "#08090D" if c in LIGHT else "#F5F7FA"
    g = []
    if pattern:
        ph = H * 0.16
        z = zh_outline()
        for row, y in enumerate(np.arange(-ph * 0.2, H, ph * 1.5)):
            for x in np.arange(-ph + (row % 2) * ph * 1.4, W, ph * 2.8):
                g.append(f'<g opacity="0.07">{badge(x, y, ph)}</g>')
    edge = _mix(c, ink, 0.35)
    lw = H * 0.028
    g.append(
        f'<rect x="0" y="{H * 0.035:.1f}" width="{W}" height="{lw:.1f}" fill="{edge}"/><rect x="0" y="{H - H * 0.035 - lw:.1f}" width="{W}" height="{lw:.1f}" fill="{edge}"/>'
    )
    return "".join(g) + body


def board_wordmark(c, W=BW, H=BH):
    """the wordmark alone, centred, with the stripes: the main board (as wide as the board allows)"""
    _, w1 = wordmark(0, 0, 1.0)
    h = min(H * 0.40, W * 0.93 / w1)
    _, w = wordmark(0, 0, h)
    g, _ = wordmark((W - w) / 2, (H - h * WM_DEEP) / 2, h, way_for(c))
    return svg(W, H, PALETTE[c], dress(c, W, H, g))


def board_wide(c, W=2 * BW, H=BH):
    """the wordmark in big letters over two board lengths, as the real boards carry one long name (pe_009, ph_044)"""
    _, w1 = wordmark(0, 0, 1.0, stripes=False)
    h = min(H * 0.54, W * 0.88 / w1)
    _, w = wordmark(0, 0, h, stripes=False)
    g, _ = wordmark((W - w) / 2, (H - h) / 2, h, way_for(c), stripes=False)
    return svg(W, H, PALETTE[c], dress(c, W, H, g))


def board_lockup(c, W=BW, H=BH):
    """the official lockup as drawn in librecorsa-logo.svg (badge, wordmark, stripes, tagline in their own places),
    scaled to fit, its letters recoloured for the board"""
    k = min(W * 0.94 / 895.0, H * 0.80 / 128.0)
    x0, y0 = (W - 895.0 * k) / 2, (H - 122.0 * k) / 2
    way = way_for(c)
    body, _ = wordmark(0, 0, (WM_BOX[3] - WM_BOX[1]), way, tagline=True)  # logo units, unscaled
    body = body.replace(f'<g transform="translate({-WM_BOX[0]:.2f} {-WM_BOX[1]:.2f}) scale(1.00000)">', "<g>", 1)
    return svg(
        W, H, PALETTE[c], dress(c, W, H, f'<g transform="translate({x0:.2f} {y0:.2f}) scale({k:.5f})">{BADGE}{body}</g>', pattern=False)
    )


def board_name(c, W=BW, H=BH):
    """the circuit's name: English (Chakra Petch Bold Italic) over Chinese (Noto Sans SC Bold)"""
    ink = "#08090D" if c in LIGHT else "#F5F7FA"
    d, w = text_path(_font(CHAKRA), NAME_EN, H * 0.30, 0.02)
    k = min(1.0, W * 0.94 / w)
    en = f'<path transform="translate({(W - w * k) / 2:.2f} {H * 0.44:.2f}) scale({k:.4f})" d="{d}" fill="{ink}"/>'
    zsz = H * 0.34
    _, zw = zh(0, 0, zsz, ink)
    zp, _ = zh((W - zw) / 2, H * 0.86, zsz, ink)
    return svg(W, H, PALETTE[c], dress(c, W, H, en + zp, pattern=False))


def board_name_zh(c, W=BW, H=BH):
    """the Chinese name alone, large"""
    ink = "#08090D" if c in LIGHT else "#F5F7FA"
    _, zw1 = zh(0, 0, 1.0, ink)
    zsz = min(H * 0.66, W * 0.92 / zw1)
    _, zw = zh(0, 0, zsz, ink)
    zp, _ = zh((W - zw) / 2, H / 2 + zsz * 0.36, zsz, ink)
    return svg(W, H, PALETTE[c], dress(c, W, H, zp))


def board_mark(c, W=BW, H=BH):
    """the badge alone, centred on a board (was a square stretched 4.3x along the 4 m board)"""
    h = H * 0.84
    return svg(W, H, PALETTE[c], dress(c, W, H, "".join(badge(x - h / 2, (H - h) / 2, h) for x in (W * 0.2, W * 0.5, W * 0.8))))


# ---- run-off paint (2026 race week: each painted section of a band carries one big graphic, readable from outside the
# track: the texture's top edge is the track side). Sized to the section (metres) at PX_PER_M, flat paint colours.
PX_PER_M = 96  # crisp up close


def runoff_wordmark(c, length_m, width_m, tall=3.0):
    """a painted section with the wordmark across most of it (white, or dark on a light colour)"""
    W, H = int(length_m * PX_PER_M), int(width_m * PX_PER_M)
    asp = (WM_BOX[2] - WM_BOX[0]) / (WM_BOX[3] - WM_BOX[1])
    h = min(H * 0.84, W * 0.92 / asp * tall)
    w = min(W * 0.92, h * asp * 1.15)
    sx = w / (h * asp)  # it fills the panel, letters drawn out up to 3 times (pg_047-051, pe_044-050)
    g, _ = wordmark(0, 0, h, "light" if c in LIGHT else "white")
    return svg(
        W, H, PAINT.get(c, PALETTE.get(c)), f'<g transform="translate({(W - w) / 2:.2f} {(H - h) / 2:.2f}) scale({sx:.5f} 1)">{g}</g>'
    )


def runoff_mark(c, length_m, width_m):
    """a painted section with the badge in the middle"""
    W, H = int(length_m * PX_PER_M), int(width_m * PX_PER_M)
    bh = H * 0.74
    return svg(W, H, PAINT.get(c, PALETTE.get(c)), badge((W - bh) / 2, (H - bh) / 2, bh))


RUNOFF = {
    "wordmark": runoff_wordmark,
    "wordtall": lambda c, l, w: runoff_wordmark(c, l, w, 6.0),
    "mark": runoff_mark,
}  # wordtall: 6 times, for the one seen flattest (T6, pe_044-048)


def board_plain(c, W=BW, H=BH):
    """a bare printed panel, no artwork (the back straight's dark wall)"""
    c_ = "#158F66" if c == "green" else PALETTE[c]  # the bare green tyre walls, sunlit in the 2024 walk (614 s) beside white kerb paint
    return svg(W, H, c_, dress(c, W, H, "", pattern=False))


def board_panel(c):
    """the long free-standing boxes beside the track: one line, 4.9 : 1 (pg_065, pg_076)"""
    return board_wide(c, W=int(4.9 * BH))


def board_square(c, W=int(2.5 * BH), H=BH):
    """the short ones: badge over nothing, the wordmark in two decks: LIBRECORSA over the circuit's Chinese name"""
    ink = "#08090D" if c in LIGHT else "#F5F7FA"
    _, w1 = wordmark(0, 0, 1.0, stripes=False)
    h = min(H * 0.30, W * 0.86 / w1)
    _, w = wordmark(0, 0, h, stripes=False)
    g, _ = wordmark((W - w) / 2, H * 0.17, h, way_for(c), stripes=False)
    z = H * 0.30
    _, zw = zh(0, 0, z, ink)
    zp, _ = zh((W - zw) / 2, H * 0.84, z, ink)
    return svg(W, H, PALETTE[c], dress(c, W, H, g + zp, pattern=False))


KINDS = {
    "panel": board_panel,
    "square": board_square,
    "plain": board_plain,
    "wordmark": board_wordmark,
    "wide": board_wide,
    "lockup": board_lockup,
    "name": board_name,
    "name_zh": board_name_zh,
    "mark": board_mark,
}


def render(svgs):
    """SVG strings -> PNG files, all in one node process (sharp renders SVG through librsvg)"""
    for f, _ in svgs:
        Path(f).parent.mkdir(parents=True, exist_ok=True)
    js = "const sharp=require('sharp');const jobs=JSON.parse(require('fs').readFileSync(0,'utf8'));(async()=>{for(const [f,s] of jobs){await sharp(Buffer.from(s)).png().toFile(f);}})();"
    subprocess.run(["node", "-e", js], input=json.dumps(svgs).encode(), cwd=REPO, check=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--"):
        OUT = Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [(str(OUT / f"lc_{k}_{c}.png"), fn(c)) for k, fn in KINDS.items() for c in PALETTE]
    render(jobs)
    print(f"brand kit: {len(jobs)} boards -> {OUT}")
    if "--sheet" in sys.argv:
        from PIL import Image, ImageDraw

        cols = list(PALETTE)
        rows = [k for k in KINDS if k != "mark"]
        tw, th = 512, 128
        S = Image.new("RGB", (tw * 3 + 140, (th + 10) * len(cols) * len(rows) // 3 + 200), (40, 40, 44))
        d = ImageDraw.Draw(S)
        i = 0
        for k in rows:
            for c in cols:
                im = Image.open(OUT / f"lc_{k}_{c}.png").convert("RGB").resize((tw, th))
                x, y = 10 + (i % 3) * (tw + 40), 10 + (i // 3) * (th + 10)
                S.paste(im, (x, y))
                i += 1
        S = S.crop((0, 0, S.width, 10 + ((i + 2) // 3) * (th + 10)))
        S.save(OUT / "_sheet.png")
        print("sheet", S.size)
