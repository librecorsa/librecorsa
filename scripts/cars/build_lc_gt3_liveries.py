"""
Draws the LC-GT3's liveries onto the paint's map of a built model: one colour picture and one for the shine of each.

  uv run --with skia-python --with fonttools --with brotli --with numpy --with scipy --with pillow python \\
      scripts/cars/build_lc_gt3_liveries.py --glb car.glb --out DIR [--size 4096] [--only handover,checker]
      [--template docs/livery-templates/lc-gt3] [--dust]

The canvas is in scripts/cars/lc_gt3_v3/paint_canvas.py, the body's lines in paint_lines.py, letters and marks in paint_type.py, and each
livery in a livery_*.py of its own. Look at one with studio.py's --livery.
"""
import argparse
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lc_gt3_v3"))

import paint_dust  # noqa: E402
import paint_lines  # noqa: E402
import paint_template  # noqa: E402
from livery_alp import VERSIONS as ALP  # noqa: E402
from livery_crest import crest  # noqa: E402
from livery_dornvek import dornvek  # noqa: E402
from livery_echo import echo  # noqa: E402
from livery_halvorn import halvorn  # noqa: E402
from livery_handover import handover  # noqa: E402
from livery_keldberg import keldberg  # noqa: E402
from livery_roscorvo import roscorvo_gt  # noqa: E402
from livery_svalbrik import svalbrik_racing  # noqa: E402
from paint_canvas import Canvas  # noqa: E402

# by the names of their pictures in public/cars/lc-gt3-r3/liveries (src/lib/cars/lc-gt3-skins.ts)
LIVERIES = {"handover": handover, "crest": crest, "echo": echo, "svalbrik": svalbrik_racing, **ALP, "roscorvo": roscorvo_gt, "halvorn": halvorn, "keldberg": keldberg,
            "dornvek_violet": dornvek}
DRAWN = {**LIVERIES, "checker": lambda c, _lines: paint_template.checker(c)}


def preview(a, lines):
    from PIL import Image

    from paint_preview import Look
    for view in a.preview:
        look = Look(a.glb, view, a.width)
        for name in a.only or LIVERIES:
            DRAWN[name](look, lines)
            Image.fromarray(look.show()).save(os.path.join(a.out, f"look_{name}_{view}.jpg"), quality=90)
        print(view, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, default=4096)
    ap.add_argument("--only", type=lambda v: v.split(","), help="just these; \"checker\" draws the test of the map itself, \"none\" no livery")
    ap.add_argument("--template", help="write the players' paint template to this folder")
    ap.add_argument("--preview", type=lambda v: v.split(","), help="don't draw the map; show the liveries from these sides (paint_preview.VIEWS)")
    ap.add_argument("--width", type=int, default=1500, help="how wide a preview is")
    ap.add_argument("--dust", action="store_true", help="write the layer of dust and rubber too")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    t = time.time()
    lines = {"crest": paint_lines.crest_follow(), "crease": paint_lines.Follow(paint_lines.crease(), (0, 0, 1)), "oval": paint_lines.Follow(paint_lines.oval(), (0, 0, 1)),
             "ring": paint_lines.Follow(paint_lines.ring(), (0, 0, 1))}
    if a.preview:
        return preview(a, lines)
    canvas = Canvas(a.glb, a.size)
    print("canvas", len(canvas.at), "texels", round(time.time() - t, 1), "s", flush=True)
    if a.template:
        paint_template.save(canvas, a.template)
    if a.dust:
        paint_dust.save(canvas, os.path.join(a.out, "dust.webp"))
        print("dust", os.path.getsize(os.path.join(a.out, "dust.webp")) // 1024, "KB", round(time.time() - t, 1), "s", flush=True)
    for name, draw in DRAWN.items():
        if name not in (a.only or LIVERIES):
            continue
        draw(canvas, lines)
        path = os.path.join(a.out, name + ".webp")
        canvas.save(path, path[:-5] + "_finish.webp")
        print(name, os.path.getsize(path) // 1024, "KB +", os.path.getsize(path[:-5] + "_finish.webp") // 1024, "KB", round(time.time() - t, 1), "s", flush=True)


if __name__ == "__main__":
    main()
