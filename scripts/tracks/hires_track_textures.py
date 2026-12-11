"""
A circuit model with the mod's own textures at up to 4096 px, for the desktops' 4K texture set (src/lib/ktx2-models.ts
`hires`). The ported model keeps its textures at 1024 px (port_ac_track.py MAX_TEX); this puts the mod's larger
originals back into the live model, every other byte (geometry, physics, materials) as it was:

    uv run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt \\
        python -P scripts/tracks/hires_track_textures.py <live.glb> <out.glb> --src <mod folder> [--max-tex 4096]
    node scripts/tracks/ktx2-track-textures.mjs <out.glb> <id>.ktx2-4k.glb --desktop --track-data <track_data.json>

then rename the result `<id>.ktx2-4k.<build>.glb` with the build it prints. Images are found by name (the porter keeps
the mod's texture names, `name@kn5` for a second texture of the same name). A source replaces an image only when it is
larger and, scaled down to the image's size, matches it (PSNR >= --min-psnr): a texture the porter baked or recoloured
(multilayer ground, skins, the drifting objects' atlas) keeps its live image. Sources are encoded as the porter would
with --max-tex (WebP, colour and alpha resized apart). Images keep their indices.

For one circuit's own textures at a larger size in the model it ships (Riverside's road, barriers and ground at 2048,
where the porter's 1024 cap left the asphalt at 15 texels a metre):

    ... hires_track_textures.py <live.glb> <out.glb> --src <mod folder> --circuit <id> --max-tex 2048 --only '<regex>'

`--circuit` reads the textures as the porter reads that circuit's (its models in order, a name two models give
different textures taken as `name@model`, its `texturePatches` painted on the larger originals) and bakes its
multilayer ground (`bakeMultilayerMasks`, the `<material>__baked.png` images) again at --max-tex. `--only` takes the
images whose names match and leaves the others as they are.
"""
import argparse
import io
import json
import os
import re
import struct
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import port_ac_track  # noqa: E402  (encode_webp_tex: the porter's own texture encode)

Image.MAX_IMAGE_PIXELS = None


def kn5_textures(path):
    """A KN5's embedded textures (name -> bytes), without reading its meshes"""
    b = open(path, 'rb').read()
    if b[:6] != b'sc6969':
        raise ValueError(f'{path}: not a kn5 file')
    o = 6
    version = struct.unpack_from('<i', b, o)[0]
    o += 4
    if version > 5:
        o += 4
    out = {}
    (count,) = struct.unpack_from('<i', b, o)
    o += 4
    for _ in range(count):
        o += 4
        (n,) = struct.unpack_from('<i', b, o)
        o += 4
        name = b[o:o + n].decode('utf-8', 'replace')
        o += n
        (size,) = struct.unpack_from('<i', b, o)
        o += 4
        out[name] = b[o:o + size]
        o += size
    return out


def read_glb(path):
    b = open(path, 'rb').read()
    jl = struct.unpack_from('<I', b, 12)[0]
    j = json.loads(b[20:20 + jl])
    bin_off = 20 + jl + 8
    return j, b, bin_off


def circuit_pool(tid, src, max_tex, wanted):
    """A circuit's textures as port_ac_track.py reads them: its models in order (merge_kn5_assets: a name two models
    give different textures is `name@model` in the second), `texturePatches` painted on, and the multilayer ground it
    bakes (`<material>__baked.png`, of the images in `wanted`) baked again with `max_tex` in place of its 1024 cap.
    name -> [(None, bytes)]"""
    cfg = dict(port_ac_track.AC_TRACKS[tid], base_dir=src)
    tex_pool, materials, seen = {}, [], {}
    for kf in port_ac_track.get_kn5_list(cfg):
        t_dict, mats, _ = port_ac_track.read_kn5_full(os.path.join(src, kf))
        port_ac_track.merge_kn5_assets(t_dict, mats, kf, tex_pool, materials, seen)
    port_ac_track.apply_texture_patches(cfg, tex_pool)
    if cfg.get('bakeMultilayerMasks'):
        cap, port_ac_track.MAX_TEX = port_ac_track.MAX_TEX, max_tex
        cache = {}
        try:
            for m in materials:
                key = f"{m['name']}__baked.png"
                if key not in wanted or key in tex_pool:
                    continue
                png = port_ac_track.bake_multilayer(m, tex_pool, cache, gain=float(cfg.get('multilayerGain', 2.0)))
                if png is not None:
                    tex_pool[key] = png
        finally:
            port_ac_track.MAX_TEX = cap
    return {name: [(None, raw)] for name, raw in tex_pool.items()}


def psnr(a, b):
    mse = float(np.mean((a.astype(np.float32) - b.astype(np.float32)) ** 2))
    return 99.0 if mse <= 1e-9 else 10 * np.log10(255.0 ** 2 / mse)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('live_glb')
    ap.add_argument('out_glb')
    ap.add_argument('--src', required=True, help='the mod folder (every .kn5 under it is read)')
    ap.add_argument('--max-tex', type=int, default=4096)
    ap.add_argument('--min-psnr', type=float, default=30.0, help='how closely a source must match the live image (dB)')
    ap.add_argument('--report', help='write a JSON report here')
    ap.add_argument('--circuit', help='an AC_TRACKS id: its textures as the porter reads them, its multilayer ground baked again')
    ap.add_argument('--only', help='a regular expression: only the images whose names match')
    args = ap.parse_args()
    only = re.compile(args.only) if args.only else None

    j, glb, bin_off = read_glb(args.live_glb)
    images = j.get('images', [])
    pool = {}
    if args.circuit:
        pool = circuit_pool(args.circuit, args.src, args.max_tex, {im.get('name', '') for im in images})
    else:
        for root, _, files in os.walk(args.src):
            for f in sorted(files):
                if f.lower().endswith('.kn5'):
                    stem = os.path.splitext(f)[0].replace(' ', '_')
                    for name, raw in kn5_textures(os.path.join(root, f)).items():
                        pool.setdefault(name, []).append((stem, raw))
    print(f'{sum(len(v) for v in pool.values())} textures in {args.src}')
    report = []
    pairs = []
    tmp = tempfile.mkdtemp(prefix='lc-hires-')
    for i, im in enumerate(images):
        name = im.get('name', '')
        if only and not only.search(name):
            continue
        base, _, stem = name.partition('@')
        cands = pool.get(name, [])
        if stem:
            root_, ext = os.path.splitext(base)
            want = os.path.splitext(stem)[0]
            cands = [(s, r) for s, r in pool.get(root_ + ext, []) if s == want] or cands
        if not cands or im.get('bufferView') is None:
            report.append({'image': i, 'name': name, 'kept': 'no source'})
            continue
        bv = j['bufferViews'][im['bufferView']]
        live = Image.open(io.BytesIO(glb[bin_off + bv.get('byteOffset', 0):bin_off + bv.get('byteOffset', 0) + bv['byteLength']]))
        live.load()
        live_alpha = live.mode in ('RGBA', 'LA')
        live_rgb = np.asarray(live.convert('RGB'))
        best = None
        for s, raw in cands:
            try:
                src = Image.open(io.BytesIO(raw))
                src.load()
            except Exception as e:  # a format Pillow can't read
                report.append({'image': i, 'name': name, 'kept': f'unreadable source ({e})'})
                continue
            if max(src.size) <= max(live.size):
                continue
            small = np.asarray(src.convert('RGB').resize(live.size, Image.LANCZOS))
            score = psnr(small, live_rgb)
            if best is None or score > best[0]:
                best = (score, raw, src.size)
        if best is None:
            report.append({'image': i, 'name': name, 'kept': 'no larger source', 'size': list(live.size)})
            continue
        score, raw, size = best
        if score < args.min_psnr:
            report.append({'image': i, 'name': name, 'kept': f'differs ({score:.1f} dB)', 'size': list(live.size), 'source': list(size)})
            continue
        webp = port_ac_track.encode_webp_tex(raw, live_alpha, args.max_tex)
        out = os.path.join(tmp, f'{i}.webp')
        open(out, 'wb').write(webp)
        pairs.append(f'#{i}={out}')
        new = Image.open(io.BytesIO(webp)).size
        report.append({'image': i, 'name': name, 'replaced': f'{live.size[0]}x{live.size[1]} -> {new[0]}x{new[1]}', 'psnr': round(score, 1)})

    print(f'{len(pairs)} of {len(images)} images replaced with larger sources')
    if pairs:
        r = subprocess.run(['node', os.path.join(HERE, 'replace-glb-images.mjs'), args.live_glb, args.out_glb, *pairs], capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit(r.stderr)
        print(r.stdout.strip().splitlines()[-1])
    for f in os.listdir(tmp):
        os.remove(os.path.join(tmp, f))
    os.rmdir(tmp)
    if args.report:
        json.dump(report, open(args.report, 'w'), indent=1)


if __name__ == '__main__':
    main()
