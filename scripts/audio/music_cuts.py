# /// script
# requires-python = "==3.12.*"
# dependencies = ["librosa==0.11.0", "numpy==2.2.6", "scipy==1.17.0"]
#
# [tool.uv]
# exclude-newer = "2026-12-01T00:00:00Z"
# ///
"""
Works out where Music replay cuts in each track of the soundtrack, like the music replays of console racing games:
src/lib/audio/music-cuts.json holds, per track id, the file's length and the cut times in seconds of file time (the
clock of <audio>.currentTime). The replay camera changes on them (src/lib/replay/music-cut-director.ts).

Rerun it after adding or changing a track, and commit the JSON:

    uv run scripts/audio/music_cuts.py                      # every track of music-catalog.ts
    uv run scripts/audio/music_cuts.py --clicks /tmp/cuts   # ...and an MP3 per track with a click on each cut, to
                                                            #    listen to before committing

Needs uv and ffmpeg on the PATH, and the MP3s in public/music (they are hosted, not committed). The same files, ffmpeg
and pinned packages give the same JSON: nothing is random.

How a cut is chosen: every note onset and tracked beat is a candidate, scored by how hard it attacks (and its bass
note, which marks downbeats), how much louder the music gets, a breath before it, a change of harmony and a change of
section (where a phrase starts). The cuts are then the best chain of candidates through the whole track, 2 to 8 s
apart, pulled towards short shots in loud, busy passages and long ones in quiet ones.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
from pathlib import Path

import librosa
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "src/lib/audio/music-catalog.ts"
MUSIC = ROOT / "public/music"
OUT = ROOT / "src/lib/audio/music-cuts.json"

SR = 22050
HOP = 256
FPS = SR / HOP
CHROMA_HOP = 512
CHROMA_FPS = SR / CHROMA_HOP

# Shot lengths (s): hard limits, and the range the target moves in with the music's energy
MIN_GAP_S = 2.0
MAX_GAP_S = 8.0
CALM_GAP_S = 6.5
BUSY_GAP_S = 3.0
# How much a shot's length away from its target costs, against a candidate's score
GAP_WEIGHT = 3.0
# Quieter than this is silence at the head or the tail of a file (dBFS)
SILENCE_DB = -55.0


def track_ids() -> list[str]:
    ids = re.findall(r'^\s*\{ id: "([a-z0-9-]+)"', CATALOG.read_text(encoding="utf-8"), re.MULTILINE)
    if not ids or len(ids) != len(set(ids)):
        raise SystemExit(f"could not read the track ids from {CATALOG}")
    return ids


def decode(path: Path) -> np.ndarray:
    """The file as mono float samples, decoded by ffmpeg (which drops the MP3's encoder delay, as browsers do)"""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


class Features:
    def __init__(self, y: np.ndarray) -> None:
        self.duration = len(y) / SR
        mel = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=2048, hop_length=HOP, n_mels=138, fmin=27.5, fmax=11000)
        mel_db = librosa.power_to_db(mel, ref=np.max)
        # Spectral flux with a frequency max filter, so a string section's vibrato does not read as notes
        self.onset = librosa.onset.onset_strength(S=mel_db, sr=SR, hop_length=HOP, lag=2, max_size=3)
        low = librosa.mel_frequencies(n_mels=138, fmin=27.5, fmax=11000) < 250
        self.bass = librosa.onset.onset_strength(S=mel_db[low], sr=SR, hop_length=HOP, lag=2, max_size=1)
        rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
        self.db = 20 * np.log10(rms + 1e-6)
        self.chroma = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=CHROMA_HOP)
        mfcc = librosa.feature.mfcc(S=mel_db, n_mfcc=13)[1:]
        self.timbre = (mfcc - mfcc.mean(axis=1, keepdims=True)) / (mfcc.std(axis=1, keepdims=True) + 1e-9)
        self.onset_times = librosa.onset.onset_detect(onset_envelope=self.onset, sr=SR, hop_length=HOP, units="time")
        _, self.beat_times = librosa.beat.beat_track(
            onset_envelope=self.onset, sr=SR, hop_length=HOP, tightness=80, trim=False, units="time"
        )
        audible = np.flatnonzero(self.db > SILENCE_DB)
        self.head = audible[0] / FPS if len(audible) else 0.0
        self.tail = min(self.duration, audible[-1] / FPS) if len(audible) else self.duration


def window(x: np.ndarray, fps: float, t0: float, t1: float) -> np.ndarray:
    """The frames of `x` (time on the last axis) from t0 to t1 s: at least one"""
    n = x.shape[-1]
    a = min(n - 1, max(0, int(round(t0 * fps))))
    b = min(n, max(a + 1, int(round(t1 * fps))))
    return x[..., a:b]


def cosine_distance(a: np.ndarray, b: np.ndarray) -> float:
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na < 1e-9 or nb < 1e-9:
        return 0.0
    return 1.0 - float(np.dot(a, b)) / (na * nb)


def clip01(x: float) -> float:
    return min(1.0, max(0.0, x))


def relative_attack(env: np.ndarray, t: float) -> float:
    """The envelope's peak at t against the strong peaks around it, so quiet passages have downbeats too"""
    peak = float(window(env, FPS, t - 0.05, t + 0.06).max())
    around = float(np.percentile(window(env, FPS, t - 8, t + 8), 95))
    return min(1.5, peak / (around + 1e-6))


def score(f: Features, times: np.ndarray) -> np.ndarray:
    sections = []
    for t in times:
        before = np.concatenate(
            [window(f.timbre, FPS, t - 4, t).mean(axis=1), 3 * window(f.chroma, CHROMA_FPS, t - 4, t).mean(axis=1)]
        )
        after = np.concatenate(
            [window(f.timbre, FPS, t, t + 4).mean(axis=1), 3 * window(f.chroma, CHROMA_FPS, t, t + 4).mean(axis=1)]
        )
        loud = abs(float(window(f.db, FPS, t, t + 4).mean() - window(f.db, FPS, t - 4, t).mean()))
        sections.append(float(np.linalg.norm(after - before)) + loud / 4)
    section_scale = float(np.percentile(sections, 95)) + 1e-9

    beats = np.asarray(f.beat_times)
    scores = []
    for i, t in enumerate(times):
        attack = relative_attack(f.onset, t)
        bass = relative_attack(f.bass, t)
        accent = clip01(float(window(f.db, FPS, t, t + 0.8).mean() - window(f.db, FPS, t - 0.8, t).mean()) / 9)
        dip = float(window(f.db, FPS, t - 0.5, t + 0.02).min())
        around = min(float(window(f.db, FPS, t - 3, t - 0.5).mean()), float(window(f.db, FPS, t, t + 1.5).mean()))
        breath = clip01((around - dip) / 12)
        harmony = clip01(
            4
            * cosine_distance(
                window(f.chroma, CHROMA_FPS, t - 1.5, t).mean(axis=1),
                window(f.chroma, CHROMA_FPS, t, t + 1.5).mean(axis=1),
            )
        )
        section = min(1.0, sections[i] / section_scale)
        on_beat = 1.0 if len(beats) and float(np.abs(beats - t).min()) <= 0.07 else 0.0
        scores.append(
            attack + 0.6 * bass + accent + 0.8 * breath + 0.8 * harmony + 1.0 * section + 0.3 * on_beat
        )
    return np.asarray(scores)


def targets(f: Features, times: np.ndarray) -> np.ndarray:
    """The shot length the music asks for at each time: short where it is loud and busy, long where it is calm"""
    probe = np.arange(f.head, max(f.head + 0.5, f.tail), 0.5)

    def loudness(t: float) -> float:
        return float(window(f.db, FPS, t - 3, t + 3).mean())

    def density(t: float) -> float:
        return float(np.count_nonzero(np.abs(f.onset_times - t) <= 3))

    loud = np.sort([loudness(t) for t in probe])
    busy = np.sort([density(t) for t in probe])
    out = []
    for t in times:
        e = 0.65 * np.searchsorted(loud, loudness(t)) / len(loud) + 0.35 * np.searchsorted(busy, density(t)) / len(busy)
        out.append(CALM_GAP_S - (CALM_GAP_S - BUSY_GAP_S) * clip01(float(e)))
    return np.asarray(out)


def pick_cuts(f: Features) -> list[float]:
    lo = f.head + MIN_GAP_S
    hi = f.tail - 1.5
    real = np.unique(np.concatenate([f.onset_times, np.asarray(f.beat_times)]))
    real = real[(real >= lo) & (real <= hi)]
    if not len(real):
        return []
    real_scores = score(f, real)
    base = float(np.median(real_scores))
    # A grid of weak candidates, taken only where nothing sounds for longer than a shot may last (a held chord, a rest)
    grid = np.arange(lo, hi, 0.25)
    times = np.concatenate([real, grid])
    values = np.concatenate([real_scores - base, np.full(len(grid), -2.0)])
    order = np.argsort(times, kind="stable")
    times, values = times[order], values[order]
    want = targets(f, times)

    best = np.full(len(times), -math.inf)
    back = np.full(len(times), -1)
    for i, t in enumerate(times):
        first = t - f.head
        if MIN_GAP_S <= first <= MAX_GAP_S:
            best[i] = -GAP_WEIGHT * math.log(first / want[i]) ** 2
        a = int(np.searchsorted(times, t - MAX_GAP_S, side="left"))
        b = int(np.searchsorted(times, t - MIN_GAP_S, side="right"))
        if b > a:
            path = best[a:b] - GAP_WEIGHT * np.log((t - times[a:b]) / want[i]) ** 2
            j = int(np.argmax(path))
            if path[j] > best[i]:
                best[i] = path[j]
                back[i] = a + j
        best[i] += values[i]

    ends = np.flatnonzero((times >= hi - MAX_GAP_S) & np.isfinite(best))
    if not len(ends):
        return []
    i = int(ends[np.argmax(best[ends])])
    cuts = []
    while i >= 0:
        cuts.append(round(float(times[i]), 3))
        i = int(back[i])
    return cuts[::-1]


def write_clicks(y: np.ndarray, cuts: list[float], path: Path) -> None:
    n = int(0.03 * SR)
    click = 0.7 * np.sin(2 * np.pi * 2000 * np.arange(n) / SR) * np.linspace(1, 0, n)
    mix = 0.6 * y.astype(np.float64)
    for t in cuts:
        a = int(t * SR)
        mix[a : a + n] += click[: max(0, len(mix) - a)]
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-b:a", "96k", str(path)],
        input=np.clip(mix, -1, 1).astype(np.float32).tobytes(),
        check=True,
    )


def main() -> None:
    args = argparse.ArgumentParser(description="Cut times for Music replay")
    args.add_argument("--clicks", type=Path, help="write an MP3 per track with a click on each cut into this folder")
    opts = args.parse_args()
    ids = track_ids()
    missing = [i for i in ids if not (MUSIC / f"{i}.mp3").is_file()]
    if missing:
        raise SystemExit(f"missing in {MUSIC}: {', '.join(missing)}")
    if opts.clicks:
        opts.clicks.mkdir(parents=True, exist_ok=True)

    lines = []
    print(f"{'track':<28}{'length':>8}{'cuts':>6}{'median':>8}{'min':>6}{'max':>6}{'on a note':>11}")
    for track in ids:
        y = decode(MUSIC / f"{track}.mp3")
        f = Features(y)
        cuts = pick_cuts(f)
        gaps = np.diff(cuts) if len(cuts) > 1 else np.asarray([0.0])
        on_note = np.mean([np.abs(f.onset_times - t).min() <= 0.05 for t in cuts]) if cuts else 0
        print(
            f"{track:<28}{f.duration:>8.1f}{len(cuts):>6}{np.median(gaps):>8.2f}{gaps.min():>6.2f}{gaps.max():>6.2f}"
            f"{on_note:>10.0%}"
        )
        lines.append(f"  {json.dumps(track)}: " + json.dumps({"durationS": round(f.duration, 3), "cutsS": cuts}, separators=(",", ":")))
        if opts.clicks:
            write_clicks(y, cuts, opts.clicks / f"{track}.mp3")
    OUT.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
