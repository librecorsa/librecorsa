"""Regenerates the interface sound's sample sets (public/audio/ui/<set>/) with Earshot.

Earshot (https://github.com/Leonxlnx/earshot, MIT; everything it renders is free for any use) renders a new take of a
catalogue design for each request below. The designs used here are learned from public-domain / CC0 recordings: a
real upright piano and a real marimba learned note by note (the tonal figures, with a theme naming the instrument, key
and room), and real hand actions (a fingertip on wood, a dial, rocker switches, a key, a page, a drawer, knocks).

Each take is trimmed, levelled to its place on the loudness ladder (docs/DESIGN.md §12) by K-weighted momentary
loudness, faded, and written as Ogg Opus (Chrome, Firefox, Safari 18.4+) and MP3 (older Safari), with manifest.json.
The same arguments give the same takes, so a rerun rewrites the same sets.

Needs: Python 3.10+, `earshot` 1.0 (base install) and ffmpeg on PATH (libopus, libmp3lame).
Usage: python scripts/audio/earshot_ui_sounds.py [--out public/audio/ui] [--work <dir for the wav takes>] [--set felt]
"""
import argparse
import json
import os
import subprocess
import sys

import numpy as np
import soundfile as sf
from scipy.signal import lfilter

from earshot.make import make

SR = 48000
FELT = {"base": "felt", "key": "E", "space": "studio"}
MARIMBA = {"base": "soft", "key": "E", "space": "studio"}

# Where each cue sits (K-weighted momentary loudness of the file, LUFS). The engine plays every file 6 dB down, which
# puts the sets on the same ladder as the synthesised fallback: move -39 ... start -22.5 at full interface volume. The
# 6 dB of the files' own headroom keeps a sharp take (a key's clack) clear of full scale
LADDER = {
    "move": -33, "tick": -30, "holdProgress": -29, "toggleOn": -27, "toggleOff": -27.5, "tab": -26, "refuse": -25.5,
    "close": -24, "open": -23.5, "back": -23, "notify": -23, "confirm": -21.5, "holdDone": -19, "start": -16.5,
}
TAPS = {"move", "tick", "holdProgress", "refuse", "toggleOn", "toggleOff"}
# The longest a file may be, s: a tap well under 200 ms audible, a phrase under about 900 ms with its tail
MAX_S = {"tap": 0.45, "phrase": 0.9}
# The seed of a take that names none
DEFAULT_SEED = 0
# The cursor's and the values' taps are damped like a felt on a string: full for `hold` s from the onset, then falling
# with the time constant `tau`, so a held direction (a tap every 110 ms) stays a row of taps, not one ringing note
DAMP = {"move": (0.045, 0.02), "tick": (0.05, 0.025), "holdProgress": (0.05, 0.025)}


def figures(theme, label, description):
    """The tonal figures of the `ui` set, on one instrument (theme): the same roles in both musical sets"""
    t = dict(theme=theme)
    return dict(label=label, description=description, cues={
        "move": [dict(sound="hover/tone", seed=s, **t) for s in range(4)],
        "tick": [dict(sound="tap/tone", seed=s, **t) for s in range(4)],
        "holdProgress": [dict(sound="tap/tone", seed=4, **t)],
        "toggleOn": [dict(sound="toggle/up", **t)],
        "toggleOff": [dict(sound="toggle/down", **t)],
        "tab": [dict(sound="next/step", **t)],
        "confirm": [dict(sound="success/fifth", dur=0.75, **t)],
        "back": [dict(sound="notify/pair", dur=0.7, **t)],
        "refuse": [dict(sound="error/double", dur=0.45, **t)],
        "open": [dict(sound="open/lift", dur=0.8, **t)],
        "close": [dict(sound="close/drop", dur=0.7, **t)],
        "notify": [dict(sound="notify/single", dur=0.8, **t)],
        "start": [dict(sound="success/triad", dur=0.9, **t)],
        "holdDone": [dict(sound="success/done", dur=0.8, **t)],
    })


SETS = {
    "felt": figures(FELT, "Felt piano", "A real upright piano played softly, in E, in a small studio room"),
    "desk": dict(label="Desk", description="Real hand actions: a fingertip on wood, a trackpad's click, rocker switches, a key, a page, a drawer", cues={
        "move": [dict(sound="hover/fingertip", seed=s) for s in range(4)],
        "tick": [dict(sound="click/trackpad", seed=s) for s in range(4)],
        "holdProgress": [dict(sound="click/trackpad", seed=4)],
        "toggleOn": [dict(sound="toggle/rocker_on")],
        "toggleOff": [dict(sound="toggle/rocker_off")],
        "tab": [dict(sound="slide/paper")],
        "confirm": [dict(sound="toggle/key_down")],
        "back": [dict(sound="back/turn")],
        "refuse": [dict(sound="thump/soft")],
        "open": [dict(sound="open/drawer")],
        "close": [dict(sound="close/drawer")],
        "notify": [dict(sound="notify/knock")],
        "start": [dict(sound="switch/industrial")],
        "holdDone": [dict(sound="success/click")],
    }),
    "marimba": figures(MARIMBA, "Marimba", "A real marimba played softly with soft mallets, in E, in a small studio room"),
}


def kweight(x):
    """BS.1770 K-weighting at 48 kHz, per channel"""
    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x, axis=0)
    return lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y, axis=0)


def momentary_max(x):
    """The loudest 400 ms window (10 ms hop), LUFS; a sound shorter than the window is measured inside one"""
    k = kweight(x)
    e = np.concatenate([np.zeros(1), np.cumsum((k ** 2).sum(axis=1))])
    w, hop, n = int(0.4 * SR), int(0.01 * SR), len(x)
    best = -np.inf
    for s in range(-w + hop, n, hop):
        a, b = max(0, s), min(n, s + w)
        best = max(best, -0.691 + 10 * np.log10(max((e[b] - e[a]) / w, 1e-20)))
    return best


def trim(x, event):
    """From just before the onset (or 150 ms before the peak, for a slow slide) to the -60 dB point, capped and faded"""
    a = np.abs(x).max(axis=1)
    peak = a.max() if len(a) else 0.0
    # A silent (or empty) render has no onset to trim from, and levelling it would divide by nothing
    if not np.isfinite(peak) or peak < 1e-6:
        raise ValueError("the render is silent")
    on = int(np.argmax(a > peak * 10 ** (-50 / 20)))
    pk = int(np.argmax(a))
    start = max(0, on - int(0.003 * SR), pk - int(0.15 * SR))
    above = np.nonzero(a > peak * 1e-3)[0]
    end = min(len(x), int(above[-1]) + int(0.02 * SR))
    cap = int(MAX_S["tap" if event in TAPS else "phrase"] * SR)
    y = x[start:min(end, start + cap)].copy()
    if start > 0:
        fi = int(0.002 * SR)
        y[:fi] *= np.linspace(0, 1, fi)[:, None]
    if event in DAMP:
        hold, tau = DAMP[event]
        t = np.arange(len(y)) / SR - (on - start) / SR - hold
        y *= np.exp(-np.maximum(t, 0) / tau)[:, None]
        # Down to the damping's -60 dB point
        y = y[: min(len(y), (on - start) + int((hold + 6.9 * tau) * SR))]
        fo = int(0.01 * SR)
    else:
        fo = int((0.12 if end - start > cap else 0.01) * SR)
    y[-fo:] *= np.linspace(1, 0, fo)[:, None] ** 2
    return y


def audible_ms(y, db):
    a = np.abs(y).max(axis=1)
    above = np.nonzero(a > a.max() * 10 ** (db / 20))[0]
    return round(1000 * (above[-1] - above[0]) / SR)


def encode(wav, out_base):
    # Bit-exact, so the same takes give the same files (no random stream serial, no encoder tag)
    exact = ["-fflags", "+bitexact", "-flags:a", "+bitexact", "-map_metadata", "-1"]
    for ext, args in (("ogg", ["-c:a", "libopus", "-b:a", "48k", "-vbr", "on", "-application", "audio"]), ("mp3", ["-c:a", "libmp3lame", "-b:a", "80k"])):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav, *exact, *args, f"{out_base}.{ext}"], check=True)


def is_recorded(design_id, theme):
    from earshot.sounds import registry

    tags = set(getattr(registry.get(design_id), "tags", ()) or ())
    if "real" in tags:
        return "learned from public-domain recordings"
    if theme:
        voice = {"felt": "a real upright piano", "soft": "a real marimba"}.get(theme["base"])
        return f"a figure of notes played on {voice}, learned note by note from public-domain recordings"
    return "made from rules"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", default=os.path.join("public", "audio", "ui"))
    p.add_argument("--work", default=os.path.join("out", "earshot-ui"))
    p.add_argument("--set", action="append")
    o = p.parse_args()
    for set_id in o.set or list(SETS):
        spec = SETS[set_id]
        work = os.path.join(o.work, set_id)
        dest = os.path.join(o.out, set_id)
        os.makedirs(work, exist_ok=True)
        os.makedirs(dest, exist_ok=True)
        manifest = {"set": set_id, "label": spec["label"], "description": spec["description"], "formats": ["ogg", "mp3"],
                    "made_with": "earshot 1.0 (MIT); renders free for any use, from CC0 / public-domain sources", "cues": {}}
        for event, takes in spec["cues"].items():
            files = []
            for i, kw in enumerate(takes):
                name = f"{event}-{i + 1}" if len(takes) > 1 else event
                raw = os.path.join(work, f"{name}.raw.wav")
                # A take with no seed of its own is seed 0 (Earshot 1.0's default, written out so another default in a
                # later Earshot still makes these files); the manifest keeps the request as written above
                r = make(None, raw, **{"seed": DEFAULT_SEED, **kw})
                take = r["takes"][0]
                x, sr = sf.read(raw, always_2d=True)
                assert sr == SR, sr
                try:
                    y = trim(x, event)
                except ValueError as err:
                    raise SystemExit(f"{set_id}/{name}: {err} ({kw})")
                gain = 10 ** ((LADDER[event] - momentary_max(y)) / 20)
                y = y * gain
                peak_db = 20 * np.log10(np.abs(y).max())
                if peak_db > -1:
                    raise SystemExit(f"{set_id}/{name}: peaks at {peak_db:.1f} dBFS")
                wav = os.path.join(work, f"{name}.wav")
                sf.write(wav, y, SR, subtype="PCM_24")
                encode(wav, os.path.join(dest, name))
                files.append({
                    "name": name,
                    "design": take["id"],
                    "recording": (take.get("member") or {}).get("recording"),
                    "made_from": is_recorded(take["id"], kw.get("theme")),
                    "request": {k: v for k, v in kw.items()},
                    "seconds": round(len(y) / SR, 3),
                    "audible_ms_20db": audible_ms(y, -20),
                    "lufs": round(momentary_max(y), 1),
                    "peak_dbfs": round(peak_db, 1),
                    "bytes": {e: os.path.getsize(os.path.join(dest, f"{name}.{e}")) for e in ("ogg", "mp3")},
                })
                print(f"{set_id}/{name}: {take['id']} {len(y) / SR:.2f} s, {files[-1]['lufs']} LUFS, peak {peak_db:.1f} dBFS", flush=True)
            manifest["cues"][event] = files
        with open(os.path.join(dest, "manifest.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(manifest, f, indent=1)
            f.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
