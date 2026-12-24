#!/usr/bin/env python3
"""
Cuts the Audi RS 5 DTM's sound bank (2019/2020, 2.0 l turbo four) out of recordings of the real car. Nothing in it is
synthesised: every sample of every file comes from the recordings, and what happens to it is cutting, resampling,
crossfading, filtering, averaging neighbouring engine cycles (noise) and levelling.

The recordings are not in the repository and neither is the bank: they belong to whoever made them (CREDITS.md,
CONTRIBUTING.md "Cars, tracks and sounds"). This script and `rs5-dtm-cuts.json` (where each cut starts and ends and the
engine's speed through it, every 0.1 s) rebuild the bank for whoever has the recordings:

  zolder     DTM Zolder 2019, René Rast's onboard, race 2: the "soundbank cut" (750.2 s) of the race's 71 minutes
  dyno       "Audi RS 5 DTM | Turbo 610 HP Engine Sound (2019 Track, Onboard & Dyno Test)", 164.8 s
  shakedown  "2019 Audi RS5 DTM Shakedown", 1178.2 s

How a cut becomes part of the engine:

1. The crank's phase is followed through it: from the engine speed in the cuts file, corrected by the phase of the firing
   order (the second crank order: the four fires every half turn) heard in the recording. The anti-lag's roar has no steady
   firing note, so its cuts keep the engine speed in the file.
2. It is read as engine cycles (two crank turns), each on the same number of points, and turned by the fraction of a cycle
   that lines its low orders up with the other cuts'.
3. Cycles are averaged with their neighbours by `denoise` (the engine repeats, wind and road do not), and the cut is
   brought to the level the others have at the same revs.
4. The cycles are put back at their recorded lengths, one cut after the next with a crossfade over one cycle, which gives
   the sweeps of the manifest's `granular` section (`src/lib/sim/granular-engine.ts` plays them cycle by cycle). The loops
   for the other cars, and for browsers without an AudioWorklet, are runs of the same cycles at one speed.

Usage:
  uv run --python 3.14 --no-project --with numpy --with scipy python3 -P scripts/audio/build_rs5_dtm_bank.py \
    --zolder zolder.webm --dyno dyno.webm --shakedown shakedown.webm --out public/cars/audi-rs5-dtm/audio \
    [--extras DIR] [--ffmpeg ffmpeg]
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import tempfile
import wave
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np
from scipy import ndimage, signal

HERE = Path(__file__).resolve().parent
RATE = 48000
L = 4096  # points per engine cycle
LOW = 24  # cycle orders compared when cuts are lined up
CYCLE_RATE = 120.0 * RATE  # samples per cycle x rpm


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0


def db(x: float) -> float:
    return 20.0 * math.log10(max(1e-9, x))


# --- the recordings -------------------------------------------------------------------------------------------------


class Recording:
    """One recording, decoded to 48 kHz mono (the onboard is mono in two channels; the others' middle is the engine)"""

    def __init__(self, path: Path, ffmpeg: str) -> None:
        pcm = subprocess.run(
            [ffmpeg, "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], check=True, stdout=subprocess.PIPE
        ).stdout
        self.x = np.frombuffer(pcm, np.float32).astype(np.float64)

    def cut(self, t0: float, t1: float, pad: float = 0.0) -> np.ndarray:
        a, b = int(round((t0 - pad) * RATE)), int(round((t1 + pad) * RATE))
        out = np.zeros(b - a)
        lo, hi = max(0, a), min(len(self.x), b)
        out[lo - a : hi - a] = self.x[lo:hi]
        return out


def highpass(x: np.ndarray, hz: float, order: int = 2) -> np.ndarray:
    return signal.sosfiltfilt(signal.butter(order, hz, "highpass", fs=RATE, output="sos"), x)


# --- engine cycles --------------------------------------------------------------------------------------------------


def crank_phase(x: np.ndarray, t: np.ndarray, rpm: np.ndarray, follow: list[int], smooth_ms: float) -> np.ndarray:
    """The engine cycle each sample falls in (cycles, continuous): the cut's engine speed, corrected by the phase of
    the orders to `follow` as they sound (4 is the firing order: four fires a cycle)"""
    f = np.interp(np.arange(len(x)) / RATE, t, rpm) / 120.0
    phase = np.cumsum(f) / RATE
    if not follow:
        return phase
    # Followed at 1 kHz: the firing order turned down to 0 Hz, a millisecond at a time
    step = RATE // 1000
    n = len(x) // step
    at = (np.arange(n) + 0.5) * step
    corr, weight = np.zeros(n), np.zeros(n)
    for k in follow:
        z = (x[: n * step] * np.exp(-2j * np.pi * k * phase[: n * step])).reshape(n, step).mean(1)
        z = ndimage.gaussian_filter1d(z, smooth_ms)
        slip = np.unwrap(np.angle(z)) / (2 * np.pi * k)
        w = np.abs(z) ** 2
        # (twice the firing order may sit half a firing off the first: only how it moves counts)
        if weight.any():
            slip -= np.average(slip - corr, weights=w * weight)
        corr = (corr * weight + slip * w) / (weight + w + 1e-30)
        weight = weight + w
    return phase + np.interp(np.arange(len(x)), at, ndimage.gaussian_filter1d(corr, smooth_ms))


def to_cycles(x: np.ndarray, phase: np.ndarray, turn: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """The whole cycles in a cut (rows of L points), each starting `turn` of a cycle late, and their lengths in samples"""
    p = phase - turn
    first, last = math.ceil(p[0] + 1e-6), math.floor(p[-1] - 1e-6)
    n = last - first
    if n < 2:
        raise ValueError("a cut shorter than two engine cycles")
    at = np.interp(first + np.arange(n * L) / L, p, np.arange(len(x)))
    edges = np.interp(first + np.arange(n + 1), p, np.arange(len(x)))
    return ndimage.map_coordinates(x, [at], order=3, mode="nearest").reshape(n, L), np.diff(edges)


def low_orders(c: np.ndarray) -> np.ndarray:
    """Each cycle's first `LOW` orders as heard above the rumble, the firing order's own strength taken down so the
    weaker orders that tell one cylinder from the next have their say"""
    h = np.fft.rfft(c, axis=1)[:, 1 : LOW + 1] / L
    h[:, [3, 7, 11, 15, 19, 23]] *= 0.5
    return h


class Cut:
    """One stretch of a recording as engine cycles"""

    def __init__(self, rec: Recording, spec: dict[str, Any], highpass_hz: float) -> None:
        self.spec = spec
        pad = 0.1
        t0, t1 = spec["t0"], spec["t1"]
        x = highpass(rec.cut(t0, t1, pad), highpass_hz)
        rpm = np.asarray(spec["rpm"], float)
        t = np.linspace(0.0, t1 - t0, len(rpm)) + pad if len(rpm) > 1 else np.array([0.0])
        phase = crank_phase(x, t, rpm, spec.get("follow", [4, 8]), spec.get("smoothMs", 11.0))
        a, b = int(pad * RATE), len(x) - int(pad * RATE)
        # Kept a little longer than the cut, so that turning the cycles never costs one
        m = int(0.06 * RATE)
        self.x, self.phase = x[a - m : b + m], phase[a - m : b + m]
        self.turn(0.0)

    def turn(self, by: float) -> None:
        self.cycles, self.length = to_cycles(self.x, self.phase, by)
        # `speed`: played this much faster, for revs just past the last ones recorded
        self.length = self.length / self.spec.get("speed", 1.0)
        self.rpm = ndimage.median_filter(CYCLE_RATE / self.length, 5, mode="nearest")


def bins(rpm: np.ndarray, step: float = 200.0) -> np.ndarray:
    return np.round(rpm / step).astype(int)


def line_up(cuts: list[Cut], ref: dict[int, np.ndarray] | None = None) -> dict[int, np.ndarray]:
    """Turns each cut so its low orders match the ones already placed at the same revs (the nearest revs, where none)"""
    ref = dict(ref or {})
    todo = sorted(cuts, key=lambda c: -len(c.rpm))
    turns = np.arange(256) / 256.0
    k = np.arange(1, LOW + 1)
    spin = np.exp(2j * np.pi * np.outer(turns, k))
    while todo:
        # The cut with the most revs in common with what is placed goes next
        cut = max(todo, key=lambda c: sum(b in ref for b in bins(c.rpm))) if ref else todo[0]
        todo.remove(cut)
        h, b = low_orders(cut.cycles), bins(cut.rpm)
        own = {int(v): h[b == v].mean(0) for v in np.unique(b)}
        if ref:
            shared = [v for v in own if v in ref] or [min(own, key=lambda v: min(abs(v - r) for r in ref))]
            score = np.zeros(len(turns))
            for v in shared:
                r = ref.get(v, ref[min(ref, key=lambda q: abs(q - v))])
                score += (spin * (own[v] * np.conj(r))).sum(1).real / (np.linalg.norm(own[v]) * np.linalg.norm(r) + 1e-12) * (b == v).sum()
            cut.turn(float(turns[int(np.argmax(score))]))
            cut.fit = float(score.max() / sum((b == v).sum() for v in shared))
            h, b = low_orders(cut.cycles), bins(cut.rpm)
            own = {int(v): h[b == v].mean(0) for v in np.unique(b)}
        else:
            cut.fit = 1.0
        for v, s in own.items():
            ref[v] = s if v not in ref else ref[v] * 0.7 + s * 0.3
    return ref


def denoise(c: np.ndarray, keep: float) -> np.ndarray:
    """Each cycle's average with its two neighbours either side, plus `keep` of what it differs from it by"""
    w = np.array([1.0, 2.0, 3.0, 2.0, 1.0]) / 9.0
    avg = ndimage.correlate1d(c, w, axis=0, mode="nearest")
    return avg + keep * (c - avg)


def layer_under(cut: Cut, others: list[Cut], used: dict[int, np.ndarray], db: float, rng: np.random.Generator) -> None:
    """Mixes a second recording of the engine at the same revs into a cut, `db` over it, the level left as it was. The
    other recording is played on, cycle after cycle, while it stays near the cut's revs; then the least used stretch
    near them takes over, over two cycles"""
    out = np.zeros_like(cut.cycles)
    head: tuple[int, int] | None = None
    old: tuple[int, int] | None = None
    fade = 0
    # Each recording at one level throughout: a car driving by gets louder and quieter over tens of cycles
    level = [ndimage.gaussian_filter1d(cycle_level(c.cycles), 8, mode="nearest") for c in others]

    def at(h: tuple[int, int]) -> np.ndarray:
        return others[h[0]].cycles[h[1]] / level[h[0]][h[1]]

    def on(h: tuple[int, int] | None) -> tuple[int, int] | None:
        return (h[0], h[1] + 1) if h is not None and h[1] + 1 < len(others[h[0]].rpm) else None

    for i, r in enumerate(cut.rpm):
        head, old = on(head), on(old)
        if head is None or abs(others[head[0]].rpm[head[1]] / r - 1) > 0.05:
            near = [(k, int(j)) for k, c in enumerate(others) for j in np.flatnonzero(np.abs(c.rpm / r - 1) < 0.025)]
            if not near:
                near = [min(((k, int(np.abs(c.rpm / r - 1).argmin())) for k, c in enumerate(others)), key=lambda h: abs(others[h[0]].rpm[h[1]] / r - 1))]
            least = min(used[k][j : j + 8].mean() for k, j in near)
            near = [h for h in near if used[h[0]][h[1] : h[1] + 8].mean() <= least + 0.25]
            old, head, fade = head, near[int(rng.integers(len(near)))], 2
        used[head[0]][head[1]] += 1
        g = math.sin(0.5 * math.pi * (3 - fade) / 3) if old is not None and fade else 1.0
        out[i] = at(head) * g + (at(old) * math.sqrt(1 - g * g) if old is not None and fade else 0.0)
        fade = max(0, fade - 1)
    was = np.median(cycle_level(cut.cycles))
    mixed = cut.cycles / was + out * 10 ** (db / 20)
    cut.cycles = mixed * was / np.median(cycle_level(mixed))


def cycle_level(c: np.ndarray) -> np.ndarray:
    return np.sqrt((c**2).mean(1)) + 1e-9


def even_levels(cuts: list[Cut], most_db: float) -> None:
    """One gain per cut, so cuts of the same revs are as loud as each other (the recorder's own gain drifts)"""
    r = np.concatenate([bins(c.rpm) for c in cuts])
    e = np.concatenate([20 * np.log10(cycle_level(c.cycles)) for c in cuts])
    curve = {int(v): float(np.median(e[r == v])) for v in np.unique(r)}
    for c in cuts:
        d = np.median([curve[int(b)] for b in bins(c.rpm)] - 20 * np.log10(cycle_level(c.cycles)))
        c.cycles = c.cycles * 10 ** (float(np.clip(d, -most_db, most_db)) / 20)


def join(cuts: list[Cut]) -> tuple[np.ndarray, np.ndarray]:
    """The cuts' cycles end to end, each cut's last cycle crossfading into the next one's first"""
    w = 0.5 - 0.5 * np.cos(np.pi * (np.arange(L) + 0.5) / L)
    rows, lens = [cuts[0].cycles], [cuts[0].length]
    for c in cuts[1:]:
        seam = rows[-1][-1] * (1 - w) + c.cycles[0] * w
        rows[-1], lens[-1] = np.vstack([rows[-1][:-1], seam]), np.r_[lens[-1][:-1], math.sqrt(lens[-1][-1] * c.length[0])]
        rows.append(c.cycles[1:])
        lens.append(c.length[1:])
    return np.vstack(rows), np.concatenate(lens)


def from_cycles(c: np.ndarray, lengths: np.ndarray, closed: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """Cycles back at their lengths: the samples and where each cycle starts (one entry more than there are cycles)"""
    g = np.r_[0.0, np.cumsum(lengths)]
    n = int(round(g[-1])) if closed else int(math.floor(g[-1])) + 1
    if closed:
        g = g * (n / g[-1])
    at = np.interp(np.arange(n), g, np.arange(len(g))) * L
    flat = c.reshape(-1)
    return ndimage.map_coordinates(flat, [at], order=3, mode="grid-wrap" if closed else "nearest"), g


def limit(x: np.ndarray, knee: float = 0.74, ceil: float = 0.94) -> np.ndarray:
    over = np.maximum(0.0, np.abs(x) - knee)
    return np.sign(x) * np.minimum(np.abs(x), knee + (ceil - knee) * np.tanh(over / (ceil - knee)))


# --- tone -----------------------------------------------------------------------------------------------------------


def third_octaves(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    f, p = signal.welch(x, RATE, nperseg=8192)
    c = 50.0 * 2 ** (np.arange(0, 24) / 3)
    c = c[c < 12000]
    return c, np.array([10 * np.log10(p[(f >= v / 2 ** (1 / 4)) & (f < v * 2 ** (1 / 4))].mean() + 1e-15) for v in c])


def tone_filter(x: np.ndarray, hz: list[float], gain_db: list[float]) -> np.ndarray:
    """A zero-phase filter through the given points (log frequency)"""
    n = len(x) + 2 * 4096
    f = np.fft.rfftfreq(n, 1 / RATE)
    g = np.interp(np.log(np.maximum(f, 1.0)), np.log(hz), gain_db)
    return np.fft.irfft(np.fft.rfft(np.pad(x, 4096)) * 10 ** (g / 20), n)[4096 : 4096 + len(x)]


# --- the files ------------------------------------------------------------------------------------------------------


def write_ogg(ffmpeg: str, x: np.ndarray, path: Path, quality: float) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d) / "x.wav"
        with wave.open(str(tmp), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
        subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(tmp), "-c:a", "libvorbis", "-q:a", str(quality), "-map_metadata", "-1", "-bitexact", str(path)], check=True)


def engine_loop(cuts: list[Cut], rpm: float, seconds: float, seed: int) -> np.ndarray:
    """A loop at one speed out of the recorded cycles nearest it: runs of cycles as they follow each other in the
    recording, crossfaded where one run gives way to the next and where the loop closes"""
    rng = np.random.default_rng(seed)
    n = max(8, int(round(seconds * rpm / 120.0)))
    pool = [(i, k) for i, c in enumerate(cuts) for k in range(len(c.rpm))]
    off = np.array([abs(cuts[i].rpm[k] / rpm - 1) for i, k in pool])
    near = set(np.argsort(off)[: max(n + 12, int((off < 0.02).sum()))].tolist())
    runs: list[list[tuple[int, int]]] = []
    for q in sorted(near):
        if runs and pool[q][0] == runs[-1][-1][0] and pool[q][1] == runs[-1][-1][1] + 1:
            runs[-1].append(pool[q])
        else:
            runs.append([pool[q]])
    runs = [r for r in runs if len(r) >= 4] or runs
    rng.shuffle(runs)
    w = 0.5 - 0.5 * np.cos(np.pi * (np.arange(L) + 0.5) / L)
    rows: list[np.ndarray] = []
    k = 0
    while len(rows) < n + 1:
        run = runs[k % len(runs)]
        k += 1
        got = [cuts[i].cycles[j] for i, j in run]
        if rows:
            rows[-1] = rows[-1] * (1 - w) + got[0] * w
            got = got[1:]
        rows += got
    rows = rows[: n + 1]
    # The loop closes over its spare last cycle
    rows[0] = rows[n] * (1 - w) + rows[0] * w
    return from_cycles(np.array(rows[:n]), np.full(n, CYCLE_RATE / rpm), closed=True)[0]


def gear_whine(rec: Recording, cuts: list[dict[str, Any]], conf: dict[str, Any], kmh: float, seconds: float) -> np.ndarray:
    """The drop gear's whine at one road speed. Its driving gear turns with the gearbox's output shaft, so its teeth meet
    `teeth` x (the gear's ratio) times a crank turn: a note locked to the road speed, in every gear between the engine's
    own orders. The cuts are read at an even road speed and only what sounds within `hz` of the note and its overtones is
    kept (the engine, the wind and the road are what is left out)"""
    pieces = []
    for s in cuts:
        t0, t1 = s["t0"], s["t1"]
        x = rec.cut(t0, t1, 0.1)
        rpm = np.asarray(s["rpm"], float)
        phase = crank_phase(highpass(x, 36.0), np.linspace(0.0, t1 - t0, len(rpm)) + 0.1, rpm, [4, 8], 11.0)
        driving, driven = conf["gears"][s["gear"] - 1]
        order = conf["teeth"] * driving / driven
        turns = 2.0 * phase[int(0.1 * RATE) : len(x) - int(0.1 * RATE)]
        note = order * conf["rpmPerKmh"][s["gear"] - 1] * kmh / 60.0
        n = int((turns[-1] - turns[0]) * order / note * RATE)
        at = np.interp(turns[0] + np.arange(n) * note / RATE / order, turns, np.arange(len(turns))) + int(0.1 * RATE)
        y = ndimage.map_coordinates(x, [at], order=3, mode="nearest")
        spec, f = np.fft.rfft(np.pad(y, RATE)), np.fft.rfftfreq(n + 2 * RATE, 1 / RATE)
        keep = np.zeros(len(f))
        for k, gain_db in conf["overtones"]:
            keep += 10 ** (gain_db / 20) * np.exp(-0.5 * ((f - k * note) / (conf["hz"] * k**0.5)) ** 2)
        pieces.append(np.fft.irfft(spec * keep, n + 2 * RATE)[RATE : RATE + n])
    # End to end, each joined where its note is in step with the one before
    fade = int(0.12 * RATE)
    w = np.sin(0.5 * np.pi * (np.arange(fade) + 0.5) / fade) ** 2
    period = int(math.ceil(RATE / note))

    def add(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        tail = a[-fade:]
        lag = max(range(period), key=lambda q: float(np.dot(tail, b[q : q + fade])))
        b = b[lag:]
        return np.concatenate([a[:-fade], tail * (1 - w) + b[:fade] * w, b[fade:]])

    y = pieces[0]
    while len(y) < int(seconds * RATE) + 2 * fade + period:
        for p in pieces[1:] or pieces:
            y = add(y, p)
    n = int(seconds * RATE)
    # The loop closes the same way
    lag = max(range(period), key=lambda q: float(np.dot(y[n - q : n - q + fade], y[:fade])))
    n -= lag
    out = y[:n].copy()
    out[:fade] = y[n : n + fade] * (1 - w) + y[:fade] * w
    return out


def without_engine(x: np.ndarray, t: np.ndarray, rpm: np.ndarray, orders: int = 24, width_hz: float = 9.0) -> np.ndarray:
    """What is left of a moment once the engine's own orders are taken out of it (the knock of a shift, a bang): played
    over the engine, it does not beat with it"""
    phase = np.cumsum(np.interp(np.arange(len(x)) / RATE, t, rpm)) / 120.0 / RATE
    step = RATE // 1000
    n = len(x) // step
    at = (np.arange(n) + 0.5) * step
    y = x.copy()
    for k in range(1, orders + 1):
        e = np.exp(-2j * np.pi * k * phase)
        z = ndimage.gaussian_filter1d((y[: n * step] * e[: n * step]).reshape(n, step).mean(1), 1000.0 / (2 * np.pi * width_hz))
        y -= 2.0 * ((np.interp(np.arange(len(x)), at, z.real) + 1j * np.interp(np.arange(len(x)), at, z.imag)) * np.conj(e)).real
    return y


def shot(rec: Recording, spec: dict[str, Any]) -> np.ndarray:
    t0, t1 = spec["t0"], spec["t1"]
    pad = 0.25
    x = rec.cut(t0, t1, pad)
    x = highpass(x, spec.get("highpassHz", 60.0))
    if "rpm" in spec:
        r = np.asarray(spec["rpm"], float)
        x = without_engine(x, np.linspace(0, len(x) / RATE, len(r)), r)
    if "tone" in spec:
        x = tone_filter(x, *spec["tone"])
    a, b = int(pad * RATE), len(x) - int(pad * RATE)
    y = x[a:b].copy()
    i, o = int(spec.get("inS", 0.004) * RATE), int(spec.get("outS", 0.06) * RATE)
    y[:i] *= 0.5 - 0.5 * np.cos(np.pi * np.arange(i) / i)
    y[-o:] *= 0.5 + 0.5 * np.cos(np.pi * np.arange(o) / o)
    return y


def main() -> None:
    ap = argparse.ArgumentParser(description="Cut the Audi RS 5 DTM's sound bank out of its recordings.")
    for name in ("zolder", "dyno", "shakedown"):
        ap.add_argument(f"--{name}", type=Path, required=True)
    ap.add_argument("--cuts", type=Path, default=HERE / "rs5-dtm-cuts.json")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--extras", type=Path, help="Also cut the sounds the game has no place for (engine start and stop, pit stop) here")
    ap.add_argument("--ffmpeg", default="ffmpeg")
    args = ap.parse_args()
    spec = json.loads(args.cuts.read_text())
    recs = {n: Recording(getattr(args, n), args.ffmpeg) for n in ("zolder", "dyno", "shakedown")}
    args.out.mkdir(parents=True, exist_ok=True)
    written: set[str] = set()
    pool = ThreadPoolExecutor(4)
    jobs: list[Future[None]] = []

    def ogg(*a: Any) -> None:
        jobs.append(pool.submit(write_ogg, *a))

    manifest: dict[str, Any] = {
        "source": "Audi RS 5 DTM 2019, cut from recordings of the car (scripts/audio/build_rs5_dtm_bank.py); see CREDITS.md for whose they are",
        "sampleRate": RATE,
        "loopSeconds": spec["loopSeconds"],
        "engine": {"ext": [], "int": []},
        "turbo": [],
        "transmission": [],
        "oneshots": [],
        **spec["manifest"],
    }

    tracks = []
    scales: dict[str, float] = {}
    for view in ("int", "ext"):
        ref: dict[int, np.ndarray] | None = None
        for layer in ("on", "off"):
            conf = spec["engine"][view][layer]
            cuts, under = [], []
            for s in [*conf["cuts"], *conf.get("under", {}).get("cuts", [])]:
                c = Cut(recs[s["from"]], s, conf["highpassHz"])
                if "tone" in s:
                    c.x = tone_filter(c.x, *s["tone"])
                    c.turn(0.0)
                c.x = c.x * 10 ** (s.get("db", 0.0) / 20)
                c.turn(0.0)
                (cuts if len(cuts) < len(conf["cuts"]) else under).append(c)
            ref = line_up(cuts, ref)
            if under:
                line_up(under, ref)
                rng, used = np.random.default_rng(7), {k: np.zeros(len(c.rpm)) for k, c in enumerate(under)}
                for c in cuts:
                    if c.spec.get("layered"):
                        layer_under(c, under, used, conf["under"]["db"], rng)
            for c in cuts:
                c.cycles = denoise(c.cycles, c.spec.get("keep", conf["keep"]))
            even_levels([c for c in cuts if "db" not in c.spec], conf["evenDb"])
            cuts.sort(key=lambda c: float(np.median(c.rpm)))
            # The view's level: full throttle at the top of the revs on `rms`, everything else as far under it as recorded
            if layer == "on":
                top = np.concatenate([cycle_level(c.cycles)[c.rpm > 8000] for c in cuts])
                scale = conf["rms"] / float(np.sqrt(np.mean(top**2)))
            for c in cuts:
                c.cycles = c.cycles * scale
                if "levelDb" in conf:
                    at, by = zip(*conf["levelDb"])
                    c.cycles = c.cycles * 10 ** (np.interp(c.rpm, at, by) / 20)[:, None]
            scales[view] = scale
            rows, lens = join(cuts)
            y, g = from_cycles(rows, lens)
            fn = f"sweep_{view}_{layer}.ogg"
            ogg(args.ffmpeg, limit(y), args.out / fn, spec["sweepQuality"])
            written.add(fn)
            tracks.append({"file": fn, "layer": layer, "source": view, "samples": len(y), "grains": [round(float(v), 2) for v in g]})
            r = CYCLE_RATE / lens
            print(f"{fn:<18} {len(y) / RATE:6.2f} s  {len(cuts):3d} cuts  {len(lens):5d} cycles  {r.min():.0f}-{r.max():.0f} rpm  rms {rms(y):.3f}  peak {np.abs(y).max():.2f}  line-up {min(c.fit for c in cuts):.2f}..{np.median([c.fit for c in cuts]):.2f}")
            for i, rpm in enumerate(conf["loops"]):
                z = limit(engine_loop(cuts, float(rpm), spec["loopSeconds"], 100 * i + len(view) + len(layer)))
                fn = f"engine_{view}_{layer}_{rpm}.ogg"
                ogg(args.ffmpeg, z, args.out / fn, spec["loopQuality"])
                written.add(fn)
                manifest["engine"][view].append({"file": fn, "layer": layer, "rpm": rpm, "channels": 1, "rms": round(rms(z), 4)})
    manifest["granular"] = {"tracks": tracks, "mix": {"ext": {"ext": 1.0, "int": 0.0}, "int": {"ext": 0.0, "int": 1.0}}, "lockstep": True, **spec.get("granular", {})}

    whine = spec["whine"]
    for flank, conf in whine["loops"].items():
        for kmh in conf["kmh"]:
            y = gear_whine(recs["zolder"], conf["cuts"], whine, float(kmh), spec["loopSeconds"])
            y *= whine["rms"] * 10 ** (conf.get("db", 0.0) / 20) / rms(y)
            fn = f"whine_{flank}_{kmh}.ogg"
            ogg(args.ffmpeg, y, args.out / fn, spec["loopQuality"])
            written.add(fn)
            manifest["transmission"].append(
                {"file": fn, "layer": "on", "drivetrainSpeed": kmh, "channels": 1, "rms": round(rms(y), 4), "gain": conf["gain"][str(kmh)], "throttle": conf["throttle"]}
            )

    for role, conf in spec["shots"].items():
        for i, s in enumerate(conf["cuts"]):
            y = shot(recs[s["from"]], s)
            # At its own level against the engine it was recorded over, or (another recording than the engine's) at `peak`
            y = y / np.abs(y).max() * conf["peak"] if "peak" in conf else limit(y * scales["ext" if role.endswith("ext") else "int"] * 10 ** (conf.get("db", 0.0) / 20))
            fn = f"shot_{role}_{i}.ogg"
            ogg(args.ffmpeg, y, args.out / fn, spec["shotQuality"])
            written.add(fn)
            manifest["oneshots"].append({"file": fn, "role": role, "channels": 1, "seconds": round(len(y) / RATE, 3), "peak": round(float(np.abs(y).max()), 3), "gain": conf.get("gain", 1.0)})
    print(f"{len(manifest['oneshots'])} one-shots: {', '.join(spec['shots'])}")

    for job in jobs:
        job.result()
    for p in args.out.glob("*.ogg"):
        if p.name not in written:
            p.unlink()
    (args.out / "manifest.json").write_text(json.dumps(manifest) + "\n")
    total = sum(p.stat().st_size for p in args.out.iterdir() if p.is_file())
    print(f"{len(written)} Ogg files and the manifest, {total / 1048576:.2f} MB -> {args.out}")

    if args.extras:
        for name, s in spec["extras"].items():
            y = shot(recs[s["from"]], s)
            ogg(args.ffmpeg, y / np.abs(y).max() * 0.8, args.extras / f"{name}.ogg", 6)
        pool.shutdown()
        for job in jobs:
            job.result()
        print(f"{len(spec['extras'])} extra sounds -> {args.extras}")


if __name__ == "__main__":
    main()
