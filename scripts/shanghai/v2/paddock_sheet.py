"""The paddock's printed things on one picture (parts/paddock_sheet.jpg): the tall red poster, the event hall's screen, an info totem, a direction sign, a banner, the hall's name strip. Own artwork: LibreCorsa's marks, the circuit's name,
our own lap line. Run once by hand from repo/: python3 scripts/shanghai/v2/paddock_sheet.py"""

import json, tempfile
from pathlib import Path
import numpy as np

V2 = Path(__file__).resolve().parent
W, H = 1024, 768
BOX = {
    "poster": (0, 0, 440, 660),
    "hall": (440, 0, 1024, 330),
    "totem": (440, 330, 570, 660),
    "blue": (570, 330, 700, 660),
    "flag": (700, 330, 1024, 660),
    "strip": (440, 660, 1024, 768),
}


def uv(k):
    x0, y0, x1, y1 = BOX[k]
    e = 1.5
    return [
        ((x0 + e) / W, (y1 - e) / H),
        ((x1 - e) / W, (y1 - e) / H),
        ((x1 - e) / W, (y0 + e) / H),
        ((x0 + e) / W, (y0 + e) / H),
    ]  # lower left, lower right, upper right, upper left


def main():
    import brand_kit as BK, board_themes as BT, frame as FR
    from PIL import Image

    r = np.random.default_rng(8)
    P = FR.to_m(np.array(json.loads((V2 / "out/roads2d.json").read_text())["roads"]["GP"]["centre"], float)[::6])
    P = P - P.min(0)
    s = 1 / np.ptp(P, axis=0).max()
    lap = lambda x, y, w: "M" + "L".join(f"{x + p[0] * s * w:.1f} {y - p[1] * s * w:.1f}" for p in P) + "Z"
    q = lambda k, dx=0, dy=0: (BOX[k][0] + dx, BOX[k][1] + dy)
    g = [
        '<defs><linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7A0F1C"/><stop offset=".55" stop-color="#D2202B"/><stop offset="1" stop-color="#F0523A"/></linearGradient><linearGradient id="n" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0A1230"/><stop offset=".5" stop-color="#0E5C6E"/><stop offset="1" stop-color="#1B1650"/></linearGradient></defs>',
        BT.rect(0, 0, W, H, "#101216"),
    ]
    g += [
        '<rect x="0" y="0" width="440" height="660" fill="url(#r)"/>',
        BT.word("zh_sh", 220, 118, 128, "#FBF6EE")[0],
        BT.word("sh_bold", 220, 226, 0, "#FBF6EE", w=330)[0],
        f'<path d="{lap(94, 496, 252)}" fill="none" stroke="#FBF6EE" stroke-width="9" stroke-linejoin="round"/>',
        BT.word("stretch_name", 220, 545, 0, "#FBF6EE", w=360)[0],
        BT.word("wide", 220, 606, 0, "#FBF6EE", w=250)[0],
    ]
    x0, y0 = q("hall")
    g += (
        [f'<rect x="{x0}" y="{y0}" width="584" height="330" fill="url(#n)"/>']
        + [
            f'<path d="M{x0 + 584 * (i - 2) / 14:.0f} 330 L{x0 + 584 * (i + 2) / 14:.0f} 0 h{r.uniform(6, 26):.0f} L{x0 + 584 * (i - 1.4) / 14:.0f} 330 Z" fill="{c}" opacity="{r.uniform(0.18, 0.55):.2f}"/>'
            for i, c in enumerate(["#27E0C0", "#2E7BFF", "#19C8E8", "#7A4BFF"] * 4)
            if 1 < i < 14
        ]
        + [BT.word("wide", x0 + 292, 176, 0, "#F2FBFF", w=330)[0], BT.word("zh_sh", x0 + 292, 100, 58, "#F2FBFF")[0]]
    )
    x0, y0 = q("totem")
    g += [
        BT.rect(x0, y0, 130, 330, "#F1F2F0"),
        BT.rect(x0, y0, 130, 84, "#CF2430"),
        BT.word("zh_sh", x0 + 65, y0 + 42, 42, "#FFFFFF")[0],
        f'<path d="{lap(x0 + 14, y0 + 190, 102)}" fill="none" stroke="#22262B" stroke-width="4"/>',
    ] + [BT.rect(x0 + 18, y0 + 216 + 22 * i, w_, 8, "#7B8288") for i, w_ in enumerate((94, 70, 86, 58))]
    x0, y0 = q("blue")
    g += (
        [BT.rect(x0, y0, 130, 330, "#1E3F9A")]
        + [
            f'<path d="M{x0 + 24} {y0 + 60 + 70 * i} h44 v-13 l24 20 l-24 20 v-13 h-44 z" fill="#F4F6FA"'
            + (f' transform="rotate(180 {x0 + 58} {y0 + 67 + 70 * i})"' if i % 2 else "")
            + "/>"
            for i in range(3)
        ]
        + [BT.word("sans", x0 + 65, y0 + 290, 0, "#F4F6FA", w=96)[0]]
    )
    x0, y0 = q("flag")
    g += [
        BT.rect(x0, y0, 324, 165, "#D3222C"),
        BT.rect(x0, y0 + 165, 324, 165, "#F3F3F1"),
        BT.word("wide", x0 + 162, y0 + 84, 0, "#FFFFFF", w=230)[0],
        BT.word("block", x0 + 162, y0 + 246, 0, "#D3222C", w=230)[0],
    ]
    x0, y0 = q("strip")
    g += [BT.rect(x0, y0, 584, 108, "#15171C"), BT.word("wide", x0 + 292, y0 + 54, 0, "#E0303A", w=470)[0]]
    f = str(Path(tempfile.gettempdir()) / "paddock_sheet.png")
    BK.render([(f, f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{"".join(g)}</svg>')])
    Image.open(f).convert("RGB").save(V2 / "parts/paddock_sheet.jpg", quality=86, optimize=True)
    Path(f).unlink()
    print((V2 / "parts/paddock_sheet.jpg").stat().st_size)


if __name__ == "__main__":
    main()
