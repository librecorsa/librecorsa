"""The recordings a free-roam city is heard with (public/audio/city/), from the Freesound files they are cut from.

    uv run --no-project --with numpy python scripts/audio/build_city_sounds.py <folder with the downloads> [name ...]

With names (day, roll, thud ...) it makes only those, and needs only their downloads.

The files' names start with their Freesound numbers, as Freesound names a download (its previews do as well as the
originals: nothing here is heard above 16 kHz). Their authors and licences are in CREDITS.md under "City sounds". Needs ffmpeg with libopus and libmp3lame on PATH.

day, night and people are a stretch of their recording at one loudness, with enough more at both ends for the game to
fade the end into the start (src/lib/audio/city/samples.ts, EDGE_S and FOLD_S). roll is one steady car rolling by, put
together from the loudest moments of every car in the recording, each brought to the same level, and the same backwards
(it is noise, so nobody hears which way it runs, and it lasts twice as long). horn is the horn, with a stretch in its
middle that repeats without a seam (HORN_LOOP) and the street's echo after it. thud, crunch and glass are a crash's three
layers, each from its first moment on and all equally loud at their loudest: the game sets how much of each is heard.
"""

import re
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

RATE = 48000
OUT = Path(__file__).resolve().parents[2] / "public/audio/city"
# name: the recording's number, from where and how long (s): its most even stretch, where nothing stands out that would be
# heard again on every round. Below the last number (Hz) is the wind in the microphone
BEDS = {"day": (325506, 0, None, 80), "night": (361088, 110, 32, 70), "people": (423007, 5, 27, 90)}
ROLL = 441881
HORN = 26186
CRASH = {"thud": (340539, 60), "crunch": (151624, 90), "glass": (592388, 120)}
CRASH_PEAK = 0.85
BED_LUFS = -26
ROLL_LUFS = -20
ROLL_S = 12


def read(path, channels):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", str(channels), "-ar", str(RATE), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, channels).astype(np.float64)


def ffmpeg(x, *args):
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", str(x.shape[1]), "-i", "-", *args], input=x.astype(np.float32).tobytes(), capture_output=True, check=True).stderr.decode()


def lufs(x):
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", ffmpeg(x, "-af", "ebur128", "-f", "null", "-"))[-1])


def highpass(x, hz):
    """No rumble under what a small speaker plays: it only eats the level"""
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    return np.fft.irfft(np.fft.rfft(x, axis=0) * (1 / np.sqrt(1 + (hz / np.maximum(f, 1e-3)) ** 8))[:, None], len(x), axis=0)


def write(name, x, target):
    x = x * 10 ** ((target - lufs(x)) / 20)
    peak = np.abs(x).max()
    if peak > 0.89:
        # (a clang on a quiet street: rounded off, not let to set everything else's level)
        x = np.where(np.abs(x) > 0.6, np.sign(x) * (0.6 + 0.29 * np.tanh((np.abs(x) - 0.6) / 0.29)), x)
    save(name, x)


def save(name, x):
    stereo = x.shape[1] == 2
    ffmpeg(x, "-c:a", "libopus", "-b:a", "96k" if stereo else "64k", "-map_metadata", "-1", str(OUT / f"{name}.ogg"))
    ffmpeg(x, "-c:a", "libmp3lame", "-b:a", "128k" if stereo else "80k", "-map_metadata", "-1", str(OUT / f"{name}.mp3"))
    print(f"{name}: {len(x) / RATE:.1f} s, {lufs(x):.1f} LUFS, peak {np.abs(x).max():.2f}")


def level(x, seconds):
    n = int(seconds * RATE)
    return np.sqrt(np.convolve((x**2).mean(axis=1), np.ones(n) / n, "same") + 1e-12)


def rolling(x):
    """One long steady car: the moments near each car's loudest, evened out and laid end to end"""
    x = highpass(x, 110)
    env = level(x, 0.25)
    loud = env > np.percentile(env, 97) * 10 ** (-9 / 20)
    edges = np.flatnonzero(np.diff(np.concatenate([[0], loud, [0]])))
    cuts = sorted(((a, b) for a, b in zip(edges[::2], edges[1::2]) if b - a > 0.5 * RATE), key=lambda c: -env[c[0] : c[1]].max())
    fade = int(0.2 * RATE)
    t = np.linspace(0, np.pi / 2, fade)[:, None]
    out = np.zeros((0, 1))
    for a, b in cuts:
        piece = x[a:b] / env[a:b, None]
        if len(out):
            out = np.concatenate([out[:-fade], out[-fade:] * np.cos(t) + piece[:fade] * np.sin(t), piece[fade:]])
        else:
            out = piece
        if len(out) > ROLL_S * RATE:
            break
    print(f"roll: {len(cuts)} cars in the recording")
    turned = out[::-1]
    out = np.concatenate([out[:-fade], out[-fade:] * np.cos(t) + turned[:fade] * np.sin(t), turned[fade:]])
    return out[: ROLL_S * RATE]


def horn(x):
    x = highpass(x, 200)[:, 0]
    env = level(x[:, None], 0.01)
    x = x[max(np.argmax(env > env.max() * 0.1) - int(0.004 * RATE), 0) :]
    env = level(x[:, None], 0.02)
    held = np.flatnonzero(env > env.max() * 0.7)
    a, b = held[0] + int(0.03 * RATE), held[-1]
    # The longest stretch of the held tone whose end sounds like its start: whole swings of it
    w = int(0.012 * RATE)
    best = None
    for start in range(a, a + int(0.03 * RATE), 12):
        for end in range(start + int(0.06 * RATE), b - w):
            p, q = x[start - w : start + w], x[end - w : end + w]
            likeness = p @ q / np.sqrt((p @ p) * (q @ q) + 1e-12) + 0.3 * (end - start) / RATE
            if best is None or likeness > best[0]:
                best = (likeness, start, end)
    likeness, start, end = best
    t = np.linspace(0, 1, w)
    # (what comes before the end fades into what comes before the start, and after it back into its own)
    before, after = x[start - w : start].copy(), x[start : start + w].copy()
    x[end - w : end] = x[end - w : end] * (1 - t) + before * t
    x[end : end + w] = after * (1 - t) + x[end : end + w] * t
    fade = int(0.05 * RATE)
    x[-fade:] *= np.linspace(1, 0, fade)
    x *= 0.8 / np.abs(x).max()
    with wave.open(str(OUT / "horn.wav"), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes((x * 32767).astype("<i2").tobytes())
    print(f"horn: {len(x) / RATE:.3f} s, HORN_LOOP = {{ start: {start / RATE:.5f}, end: {end / RATE:.5f} }}, likeness {likeness:.3f}")


def crash(name, x, floor):
    """One layer of a crash, from the moment it starts to where it has died away"""
    x = highpass(x, floor)
    env = level(x, 0.004)
    x = x[max(int(np.argmax(env > env.max() * 0.06)) - int(0.002 * RATE), 0) :]
    env = level(x, 0.03)
    x = x[: np.flatnonzero(env > env.max() * 0.004)[-1]]
    fade_in, fade_out = int(0.001 * RATE), int(0.06 * RATE)
    x[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
    x[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None]
    x *= CRASH_PEAK / np.abs(x).max()
    save(name, x)


def main():
    folder, names = Path(sys.argv[1]), sys.argv[2:]
    sources = {**{n: v[0] for n, v in BEDS.items()}, "roll": ROLL, "horn": HORN, **{n: v[0] for n, v in CRASH.items()}}
    unknown = [n for n in names if n not in sources]
    if unknown:
        sys.exit(f"no such sound: {unknown}")
    found = {n: next(iter(sorted(folder.glob(f"{sources[n]}*"))), None) for n in names or sources}
    missing = [f"{n} ({sources[n]})" for n, p in found.items() if p is None]
    if missing:
        sys.exit(f"not in {folder}: {missing}")
    OUT.mkdir(parents=True, exist_ok=True)
    for name, path in found.items():
        if name in BEDS:
            _, start, seconds, floor = BEDS[name]
            x = highpass(read(path, 2), floor)
            write(name, x[int(start * RATE) :][: int(seconds * RATE) if seconds else None], BED_LUFS)
        elif name in CRASH:
            crash(name, read(path, 1), CRASH[name][1])
        elif name == "roll":
            write(name, rolling(read(path, 1)), ROLL_LUFS)
        else:
            horn(read(path, 1))


main()
