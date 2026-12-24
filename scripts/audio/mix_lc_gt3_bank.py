#!/usr/bin/env python3
"""
Mixes the LC-GT3's sound bank from its own simulated engine and recorded ones.

The LC-GT3's engine (`import_engine_sim_bank.py`) is clean: nearly all of a loop sits in one or two orders, the cockpit
is 15-35 dB darker over 1.5 kHz than any recorded car's, and there is no skid, wind, tyre or bodywork recording. This
script keeps that engine as the voice and lays recorded engines under it, locked to its crank so the ear hears one engine:

- every recorded loop is taken into the crank domain (`lock`): its engine cycles are found from its own firing note, the
  wobble of its revs is taken out, and it is read back at the LC-GT3's cycle rate, in phase with its firing;
- a six's firing groups land on a flat-plane V8's: its 1.5th, 3rd, 4.5th, 6th orders become the 2nd, 4th, 6th, 8th;
- a cross-plane V8 brings the half orders (the rumble) and its overrun's gurgle;
- each loop is assembled from cycles taken out of order, so no recording is heard as it was recorded;
- the mix is brought most of the way to one spectrum of its own per view, load and revs (`TARGET`), so the balance is
  neither recorded car's, and to the bank's levels as they were.

The one-shots (pops, shifts, limiter) and the skid, traction control, wind, tyre and bodywork loops the bank lacked are
made from the same recordings.

The recordings belong to their authors and are used with their permission, in LibreCorsa only: the mixed bank is hosted
with the other cars' and never goes into the repository, and CREDITS.md names both authors.

  uv run --python 3.14 --no-project --with numpy --with scipy \
    python3 -P scripts/audio/mix_lc_gt3_bank.py --own <lc-gt3 bank> --v8 <euronascar bank> --six <ligier-jsp4 bank> --out <dir>
    [--tc <bank with the ligier's tc_ext/tc_int>] [--ffmpeg ffmpeg]
"""

from __future__ import annotations

import argparse
import functools
import importlib.util
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.ndimage import map_coordinates

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("synth_f1_2025_bank", HERE / "synth_f1_2025_bank.py")
assert _spec and _spec.loader
F1 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(F1)
RATE = F1.RATE

# Samples per engine cycle (two crank turns) in the crank domain
M = 4096
VIEWS = ("ext", "int")

# The recorded loops, by source and by the bank's own name for them: the revs of the V8 they become (15 x the firing note
# that becomes the 4th order) and the cycle harmonic their revs are followed by
SIX = {
    "3606a": (2723, 8), "4198c": (3128, 8), "bmw_m4_gt4_ext_far": (4041, 8), "bmw_m240i_int_high": (4218, 8),
    "m2_high5": (4284, 8), "bmw_m4_gt4_int": (4329, 8), "5787a": (4338, 8), "6486a": (4866, 8), "7348c": (5508, 8),
    "7509c": (5637, 8), "7 ExhL_02462": (1692, 8), "10 ExhL_03829": (2634, 8), "12 ExhL_04920": (3389, 8),
    "7 EngB_02462": (1692, 8), "10 EngB_03829": (2634, 8), "12 EngB_04920": (3388, 8),
}
V8 = {
    "mustang3000": (3640, 8), "3000intE": (4781, 10), "3000intEOFF": (4780, 5), "mustang5000": (5055, 9),
    "5000INTEOFF": (5811, 5), "5000INTEUP": (5869, 5), "700front": (5888, 8), "7000": (6617, 3), "8000INTO": (8398, 5),
}

# What each view and layer is made of: chains of loops along the revs (neighbours crossfaded), with their level against
# the LC-GT3's own engine (dB): the part on the engine's orders, and the rest (flow, crackle, mechanical noise)
LAYERS = {
    ("ext", "on"): [
        (SIX, ["3606a", "5787a", "6486a", "7509c"], -3.0, -2.0),
        (V8, ["mustang3000", "mustang5000", "7000"], -5.0, -4.0),
    ],
    ("int", "on"): [
        (SIX, ["10 EngB_03829", "bmw_m4_gt4_int", "7348c"], -4.0, -2.0),
        (V8, ["3000intE", "5000INTEUP", "8000INTO"], -5.0, -3.0),
    ],
    ("ext", "off"): [
        (SIX, ["7 ExhL_02462", "3606a", "bmw_m4_gt4_ext_far", "m2_high5"], -5.0, 1.0),
        (V8, ["mustang3000", "5000INTEOFF", "7000"], -1.0, 3.0),
    ],
    ("int", "off"): [
        (SIX, ["7 EngB_02462", "4198c", "bmw_m240i_int_high"], -6.0, -1.0),
        (V8, ["3000intEOFF", "5000INTEOFF"], 0.0, 3.0),
    ],
}
# The LC-GT3's own loops: how much of what is off its engine's orders is kept (the overrun's made flow noise gives way
# to the recorded one)
OWN_REST_DB = {"on": 0.0, "off": -9.0}
# On load its own harmonics carry the top end, a flat-plane V8's edge the recorded cars have not got: a shelf (Hz, dB) on
# them ahead of the mix, more in the cockpit, whose loops went through a dark cabin
OWN_EDGE = {("ext", "on"): (900.0, 6.0), ("int", "on"): (700.0, 13.0)}
# The balance of the engine's orders is evened along the revs over this much of them (a share), so the note does not
# change hands from one row of loops to the next
ORDERS_EVENED = 0.15

# The spectrum the bank is brought to as the player plays it, third octaves from 31.5 Hz (dB of the whole, at 3000, 5000
# and 7000 rpm): a flat-plane V8's, its howl over 350-1000 Hz and its top end growing with the revs [design]
BANDS = np.array([31.5 * 2 ** (i / 3) for i in range(28)])
TARGET_RPM = (3000, 5000, 7000)
TARGET = {
    ("ext", "on"): [
        [-38, -33, -29, -26, -20, -13, -10, -9, -10, -9, -11, -14, -14, -15, -18, -20, -21, -22, -24, -26, -28, -31, -34, -38, -44, -50, -56, -62],
        [-42, -38, -34, -30, -26, -20, -15, -11, -11, -9, -9, -11, -12, -12, -14, -15, -17, -19, -21, -22, -24, -27, -30, -34, -40, -47, -54, -60],
        [-46, -42, -38, -34, -31, -26, -20, -15, -13, -11, -9, -10, -10, -11, -12, -13, -15, -16, -18, -19, -21, -24, -27, -31, -37, -44, -52, -58],
    ],
    ("ext", "off"): [
        [-34, -30, -27, -23, -19, -14, -11, -9, -10, -10, -12, -14, -15, -16, -18, -20, -21, -22, -24, -26, -28, -31, -34, -38, -44, -50, -56, -62],
        [-38, -34, -30, -26, -23, -18, -14, -11, -10, -10, -10, -12, -13, -14, -16, -17, -19, -20, -22, -24, -26, -28, -31, -35, -41, -48, -54, -60],
        [-41, -37, -33, -30, -27, -22, -17, -13, -11, -10, -10, -11, -12, -13, -15, -16, -17, -19, -20, -22, -24, -26, -29, -33, -39, -46, -53, -59],
    ],
    ("int", "on"): [
        [-22, -21, -20, -18, -16, -12, -10, -9, -10, -10, -12, -14, -15, -15, -17, -18, -20, -21, -23, -25, -28, -31, -35, -40, -46, -52, -58, -64],
        [-25, -24, -22, -21, -19, -15, -12, -10, -10, -10, -10, -12, -13, -13, -15, -16, -17, -19, -21, -23, -25, -28, -32, -36, -42, -49, -56, -62],
        [-28, -26, -25, -23, -22, -18, -15, -12, -11, -11, -10, -11, -12, -12, -13, -14, -16, -17, -19, -21, -23, -26, -29, -34, -40, -47, -54, -60],
    ],
    ("int", "off"): [
        [-19, -18, -17, -16, -14, -12, -10, -9, -10, -11, -12, -14, -15, -15, -17, -18, -19, -20, -22, -24, -27, -30, -34, -38, -44, -50, -56, -62],
        [-21, -20, -19, -18, -16, -14, -12, -10, -10, -11, -11, -12, -13, -14, -15, -16, -17, -19, -20, -22, -24, -27, -31, -35, -41, -47, -54, -60],
        [-23, -22, -20, -19, -18, -16, -14, -11, -11, -11, -11, -12, -13, -13, -14, -15, -16, -17, -19, -20, -22, -25, -29, -33, -39, -45, -52, -58],
    ],
}
# How far the mix is taken to it, and by how much at most in a band (dB)
TARGET_SHARE = 0.8
EQ_LIMIT_DB = 16.0


def db(x: float) -> float:
    return 10 ** (x / 20)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x))) + 1e-20)


@functools.lru_cache(None)
def decode(ffmpeg: str, path: Path) -> np.ndarray:
    out = subprocess.run(
        [ffmpeg, "-loglevel", "error", "-i", str(path), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "pipe:1"],
        capture_output=True, check=True,
    )
    return np.frombuffer(out.stdout, np.float32).astype(np.float64)


# ---- The crank domain ------------------------------------------------------------------------------------------------


def cycle_rate(x: np.ndarray, near: float, harmonics: list[int], span: float = 0.03) -> float:
    """The cycle rate (Hz) about `near` whose multiples carry the most of a loop"""
    n = len(x)
    spec = np.abs(np.fft.rfft(x * np.hanning(n), 4 * n))
    df = RATE / (4 * n)
    best = (0.0, near)
    for f in near * np.exp(np.arange(-span, span, 0.0004)):
        k = np.array([h * f / df for h in harmonics])
        k = k[k < len(spec) - 2]
        i = k.astype(int)
        s = float((spec[i] * (1 - (k - i)) + spec[i + 1] * (k - i)).sum())
        if s > best[0]:
            best = (s, float(f))
    return best[1]


def phase_track(x: np.ndarray, f: float, h: int, bw: float = 6.0, smooth_hz: float = 4.0) -> tuple[np.ndarray, float]:
    """The engine's cycles over a loop (a loop itself), from its cycle harmonic `h`; and how many cycles it holds"""
    n = len(x)
    fr = np.fft.fftfreq(n, 1 / RATE)
    w = np.exp(-0.5 * ((fr - h * f) / (bw / 2)) ** 2)
    w[fr <= 0] = 0
    ph = np.unwrap(np.angle(np.fft.ifft(np.fft.fft(x) * w)))
    total = ph[-1] - ph[0] + (ph[1] - ph[0])
    line = np.arange(n) * total / n
    wobble = np.fft.ifft(np.fft.fft(ph - ph[0] - line) * np.exp(-0.5 * (fr / smooth_hz) ** 2)).real
    return (line + wobble) / (2 * np.pi * h), total / (2 * np.pi * h)


def lock(x: np.ndarray, f: float, h: int) -> tuple[np.ndarray, int]:
    """A loop at M samples per engine cycle, its revs' wobble gone: [cycles x M] samples, and the cycles"""
    x = x - x.mean()
    n = len(x)
    phi, total = phase_track(x, f, h)
    # A loop that holds whole firing groups but not whole cycles: laid end to end until its cycles close
    laps = min((1, 2, 3, 4), key=lambda k: (round(abs(k * total - round(k * total)), 1), k))
    cycles = int(round(laps * total))
    p = np.maximum.accumulate(np.concatenate([phi - total, phi, phi + total]) + np.arange(3 * n) * 1e-12)
    t = np.arange(-n, 2 * n, dtype=float)
    q = np.arange(cycles * M) / M * (laps * total / cycles)
    lap = np.floor(q / total)
    y = map_coordinates(x, [np.mod(np.interp(q - lap * total, p, t), n)], order=3, mode="grid-wrap")
    return y, cycles


def split(y: np.ndarray, cycles: int, width: float = 0.10) -> tuple[np.ndarray, np.ndarray]:
    """A crank-domain loop's part on the engine's half orders, and the rest"""
    spec = np.fft.rfft(y)
    q = np.arange(len(spec)) / cycles
    m = np.clip((width * 1.5 - np.abs(q - np.round(q))) / (width * 0.5), 0, 1)
    m[q < 0.5] = 0
    on = np.fft.irfft(spec * m, len(y))
    return on, y - on


def shuffle(on: np.ndarray, rest: np.ndarray, cycles: int, want: int, rng: np.random.Generator, seg: int = 14) -> tuple[np.ndarray, np.ndarray]:
    """`want` cycles, a loop, assembled from runs of cycles taken from anywhere in the loop, a cycle crossfaded at each join"""
    a, b = np.zeros(want * M), np.zeros(want * M)
    joins = max(1, round(want / seg))
    edges = np.round(np.linspace(0, want, joins + 1)).astype(int)
    ramp = np.linspace(0, 1, M, endpoint=False)
    for k in range(joins):
        length = edges[k + 1] - edges[k]
        start = int(rng.integers(0, cycles))
        src = np.mod(np.arange((length + 1) * M) + start * M, cycles * M)
        dst = np.mod(np.arange((length + 1) * M) + edges[k] * M, want * M)
        env = np.ones(len(src))
        env[:M], env[-M:] = ramp, 1 - ramp
        # (cycles in step add in level, the rest in power)
        np.add.at(a, dst, on[src] * env)
        np.add.at(b, dst, rest[src] * np.sin(env * np.pi / 2))
    return a, b


def read_at(y: np.ndarray, phase: np.ndarray, rate_ratio: float) -> np.ndarray:
    """A crank-domain loop read at `phase` (cycles, per output sample); `rate_ratio`: how many of its samples per output one"""
    if rate_ratio > 1:
        spec = np.fft.rfft(y)
        nu = np.arange(len(spec)) / len(y) * rate_ratio
        spec *= np.clip((0.5 - nu) / 0.04, 0, 1)
        y = np.fft.irfft(spec, len(y))
    return map_coordinates(y, [np.mod(phase * M, len(y))], order=3, mode="grid-wrap")


def mean_cycle(y: np.ndarray) -> np.ndarray:
    return y.reshape(-1, M).mean(0)


def in_step(y: np.ndarray, ref: np.ndarray, lo: int = 3, hi: int = 24) -> int:
    """How far (samples of a cycle) `y` has to turn for its mean cycle's harmonics `lo`..`hi` to stand most in step with `ref`'s"""
    a, b = np.fft.rfft(mean_cycle(y)), np.fft.rfft(ref)
    c = np.zeros(len(a), complex)
    # (by the root of their product: the strongest line alone does not set the phase of all)
    p = a[lo : hi + 1].conj() * b[lo : hi + 1]
    c[lo : hi + 1] = p / np.sqrt(np.abs(p) + 1e-30)
    return int(np.argmax(np.fft.irfft(c, M)))


# ---- The loops -------------------------------------------------------------------------------------------------------


class Source:
    """A recorded bank's loops in the crank domain, by their names in it"""

    def __init__(self, ffmpeg: str, bank: Path, table: dict[str, tuple[int, int]], harmonics: list[int]):
        manifest = json.loads((bank / "manifest.json").read_text())
        files = {e["fsbName"]: e["file"] for v in VIEWS for e in manifest["engine"][v]}
        self.table = table
        self.loops: dict[str, tuple[np.ndarray, np.ndarray, int]] = {}
        for name, (rpm, h) in table.items():
            x = decode(ffmpeg, bank / files[name])
            y, cycles = lock(x, cycle_rate(x - x.mean(), rpm / 120, harmonics), h)
            on, rest = split(y, cycles)
            level = rms(on + rest)
            self.loops[name] = (on / level, rest / level, cycles)

    def chain(self, names: list[str], rpm: float) -> list[tuple[str, float]]:
        """The loops either side of `rpm` and their shares (power)"""
        keys = [self.table[n][0] for n in names]
        if rpm <= keys[0]:
            return [(names[0], 1.0)]
        for i in range(1, len(keys)):
            if rpm <= keys[i]:
                f = np.log(rpm / keys[i - 1]) / np.log(keys[i] / keys[i - 1])
                return [(names[i - 1], float(np.cos(f * np.pi / 2))), (names[i], float(np.sin(f * np.pi / 2)))]
        return [(names[-1], 1.0)]


def biquad_db(f: np.ndarray, kind: str, hz: float, gain: float, q: float = 1.0) -> np.ndarray:
    """The player's biquads (Web Audio's), dB at `f`"""
    w0 = 2 * np.pi * min(hz, RATE * 0.4999) / RATE
    c, s = np.cos(w0), np.sin(w0)
    A = 10 ** (gain / 40)
    if kind == "peaking":
        al = s / (2 * q)
        b, a = [1 + al * A, -2 * c, 1 - al * A], [1 + al / A, -2 * c, 1 - al / A]
    elif kind == "highshelf":
        r = 2 * np.sqrt(A) * s / 2 * np.sqrt(2)
        b = [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r)]
        a = [A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r]
    else:
        al = s / (2 * 10 ** (q / 20))
        b, a = [(1 - c) / 2, 1 - c, (1 - c) / 2], [1 + al, -2 * c, 1 - al]
    _, h = signal.freqz(b, a, worN=2 * np.pi * f / RATE)
    return 20 * np.log10(np.abs(h) + 1e-9)


def player_db(manifest: dict, view: str, layer: str, rpm: float) -> np.ndarray:
    """What the player's filters do to a steady loop, dB per band (`Lc26SoundBank.update`)"""
    tone, load = manifest["viewTone"][view], manifest["loadFilter"]
    on = 1.0 if layer == "on" else 0.0
    lo, top = 0.75 * 1900, 1.35 * 8000
    norm = min(1, max(0, (rpm - lo) / (top - lo)))
    return (
        biquad_db(BANDS, "peaking", tone["peakHz"], tone["peakDb"], tone["peakQ"])
        + biquad_db(BANDS, "highshelf", tone["shelfHz"], tone["shelfDb"])
        + biquad_db(BANDS, "lowpass", load["coastHz"] * (load["loadHz"] / load["coastHz"]) ** on, 0, 0.65)
        + biquad_db(BANDS, "highshelf", 1650, -1.5 + norm * 5 * (0.4 + 0.6 * on))
    )


def band_levels(x: np.ndarray) -> np.ndarray:
    p = np.abs(np.fft.rfft(x)) ** 2
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    b = np.array([p[(f >= c * 2 ** (-1 / 6)) & (f < c * 2 ** (1 / 6))].sum() for c in BANDS])
    return 10 * np.log10(b / p[(f > 25) & (f < 18000)].sum() + 1e-14)


def to_target(x: np.ndarray, manifest: dict, view: str, layer: str, rpm: float) -> np.ndarray:
    """The mix brought `TARGET_SHARE` of the way to the bank's own spectrum, over octaves (its orders keep their shape)"""
    table = np.array(TARGET[(view, layer)], float)
    want = np.array([np.interp(rpm, TARGET_RPM, table[:, i]) for i in range(len(BANDS))]) - player_db(manifest, view, layer, rpm)
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    y = x
    for _ in range(3):
        off = want - band_levels(y)
        # Over 2/3 octave either way, by the bands' powers in it: a band between two orders has nothing to raise
        power = 10 ** (band_levels(y) / 10)
        off = np.array([10 * np.log10(np.sum(w * 10 ** (want / 10)) / np.sum(w * power)) for w in (np.exp(-0.5 * ((np.arange(len(BANDS)) - i) / 1.6) ** 2) for i in range(len(BANDS)))])
        eq = np.clip(TARGET_SHARE * off, -EQ_LIMIT_DB, EQ_LIMIT_DB)
        eq -= np.average(eq, weights=power)
        g = np.interp(np.log2(np.maximum(f, 20)), np.log2(BANDS), eq)
        y = np.fft.irfft(np.fft.rfft(y) * 10 ** (g / 20) * np.clip((f - 14) / 10, 0, 1), len(x))
    return y


def mix_loop(own: np.ndarray, rpm: float, view: str, layer: str, manifest: dict, sources: dict[int, Source], seed: int) -> np.ndarray:
    n = len(own)
    rng = np.random.default_rng(seed)
    own = own - own.mean()
    # The engine's own cycles: exact in a held loop, followed in the free-running idle's
    phi, total = phase_track(own, cycle_rate(own, rpm / 120, [4, 8, 12, 16]), 8, bw=10.0, smooth_hz=6.0)
    cycles = int(round(total))
    phase = phi * (cycles / total)
    y, k = lock(own, total * RATE / n, 8)
    on, rest = split(y, k)
    ref = mean_cycle(on)
    if (view, layer) in OWN_EDGE:
        hz, lift = OWN_EDGE[(view, layer)]
        f = np.arange(len(on) // 2 + 1) / len(on) * M * k / n * RATE
        on = np.fft.irfft(np.fft.rfft(on) * db(lift * 0.5) ** (1 + np.tanh(np.log2(np.maximum(f, 1) / hz) * 1.5)), len(on))
    # (its cycle 0 where the loop starts)
    level = rms(own)
    kept = read_at(on, phase, M * cycles / n) + db(OWN_REST_DB[layer]) * read_at(rest, phase, M * cycles / n)
    out = kept / level
    for table, names, on_db, rest_db in LAYERS[(view, layer)]:
        src = sources[id(table)]
        for name, share in src.chain(names, rpm):
            s_on, s_rest, s_cycles = src.loops[name]
            a, b = shuffle(s_on, s_rest, s_cycles, cycles, rng)
            both = np.roll(db(on_db) * a + db(rest_db) * b, in_step(a, ref))
            out = out + share * read_at(both, phase, M * cycles / n)
    return to_target(out, manifest, view, layer, rpm)


# ---- One-shots and the other recordings ------------------------------------------------------------------------------

# One burst of overrun burble per lift, from most of the pedal down to little of it, as both recorded cars have it: its
# level falls as the pedal comes back in [design; between the two]
BACKFIRE = {
    "triggerGas": 0.7,
    "maxGas": 0.4,
    "minRpm": 3800,
    "maxRpm": 9000,
    "throttleGain": {v: [[0.0, 1.0], [0.1, 0.92], [0.2, 0.8], [0.3, 0.64], [0.4, 0.46], [0.5, 0.29], [0.6, 0.14], [0.7, 0.04], [0.75, 0.0], [1.0, 0.0]] for v in VIEWS},
    "chance": {"ext": 0.95, "int": 0.95},
    "pitchJitterSt": {"ext": 1.5, "int": 1.0},
}
# Level of a burst against the overrun's loops at the top (its RMS over its loudest 0.2 s, dB)
BURST_DB = {"ext": 3.0, "int": 1.0}
BURSTS = 10


def resample(x: np.ndarray, rate: float) -> np.ndarray:
    """`x` played `rate` times as fast"""
    n = max(8, int(len(x) / rate))
    if rate > 1:
        spec = np.fft.rfft(x)
        spec *= np.clip((0.5 / rate - np.arange(len(spec)) / len(x)) / 0.02, 0, 1)
        x = np.fft.irfft(spec, len(x))
    return map_coordinates(x, [np.arange(n) * rate], order=3, mode="nearest")


def onsets(x: np.ndarray) -> list[int]:
    """Where a burst's single bangs start (samples)"""
    w = int(0.004 * RATE)
    level = 20 * np.log10(np.sqrt(np.convolve(x**2, np.ones(w) / w, "same"))[::w] / np.max(np.abs(x)) + 1e-6)
    out: list[int] = []
    for i in range(2, len(level)):
        if level[i] > -26 and level[i] - level[i - 2] > 8 and (not out or (i - out[-1]) * w > 0.03 * RATE):
            out.append(i)
    return [max(0, (i - 2) * w) for i in out]


def filt(x: np.ndarray, lo: float | None = None, hi: float | None = None, order: int = 2) -> np.ndarray:
    if lo:
        x = signal.sosfilt(signal.butter(order, lo, "hp", fs=RATE, output="sos"), x)
    if hi:
        x = signal.sosfilt(signal.butter(order, hi, "lp", fs=RATE, output="sos"), x)
    return x


def loudest(x: np.ndarray, seconds: float = 0.2) -> float:
    w = min(len(x), int(seconds * RATE))
    c = np.concatenate([[0], np.cumsum(x**2)])
    return float(np.sqrt(np.max(c[w:] - c[:-w]) / w) + 1e-20)


def bursts(six: list[np.ndarray], v8: list[np.ndarray], own: list[np.ndarray], view: str) -> list[np.ndarray]:
    """Overrun bursts: a run of one car's bangs, another's over it from elsewhere in its burst, and our own crack on the first"""
    rng = np.random.default_rng(41 if view == "ext" else 43)
    out = []
    for k in range(BURSTS):
        n = int(rng.uniform(0.75, 1.15) * RATE)
        y = np.zeros(n)
        pair = [(v8, rng.uniform(1.06, 1.22), 1.0), (six, rng.uniform(1.12, 1.34), 0.8)]
        if k % 3 == 2:
            pair = [(six, rng.uniform(1.15, 1.32), 1.0), (v8, rng.uniform(0.94, 1.1), 0.75)]
        at = 0
        for bank, rate, level in pair:
            x = bank[(k + int(rng.integers(0, 2)) * 2) % len(bank)]
            starts = [o for o in onsets(x) if o < len(x) * 0.55] or [0]
            seg = resample(x[starts[int(rng.integers(0, len(starts)))] :], rate)
            # (the second a little behind the first: not both cars' bangs on one instant)
            m = min(len(seg), n - at)
            y[at : at + m] += level * seg[:m] / loudest(seg)
            at = int(rng.uniform(0.045, 0.13) * RATE)
        crack = own[k % len(own)]
        m = min(len(crack), n)
        y[:m] += (0.55 if view == "ext" else 0.4) * crack[:m] / loudest(crack, 0.03)
        # It dies away with the unburnt fuel
        t = np.arange(n) / RATE
        y *= np.exp(-t / rng.uniform(0.38, 0.62)) * np.clip((n / RATE - t) / 0.12, 0, 1) * np.clip(t / 0.002, 0, 1)
        y = filt(y, 70 if view == "ext" else 45, 7500 if view == "ext" else 4200)
        out.append(y / loudest(y))
    return out


def shifts(role: str, own: list[np.ndarray], layers: list[tuple[np.ndarray, float, float, float]]) -> list[np.ndarray]:
    """The car's own shift sounds with recorded gear changes laid in: (recording, its start in ours s, rate, level dB)"""
    rng = np.random.default_rng(len(role) * 7 + sum(map(ord, role)))
    out = []
    for x in own:
        y = np.concatenate([x, np.zeros(int(0.08 * RATE))])
        for rec, at, rate, level in layers:
            seg = resample(rec, rate * rng.uniform(0.95, 1.06))
            i = int((at + rng.uniform(-0.004, 0.004)) * RATE)
            m = min(len(seg), len(y) - i)
            y[i : i + m] += db(level + rng.uniform(-1.5, 1.5)) * loudest(x, 0.05) / loudest(seg, 0.05) * seg[:m]
        n = int(0.06 * RATE)
        y[-n:] *= np.linspace(1, 0, n)
        out.append(y)
    return out


def blend_loops(parts: list[tuple[np.ndarray, float, float]], seconds: float, level: float) -> np.ndarray:
    """One loop from several recorded ones: (loop, rate, level), each laid end to end and closed on itself over 0.25 s"""
    n, fade = int(seconds * RATE), int(0.25 * RATE)
    y = np.zeros(n)
    for x, rate, g in parts:
        long = resample(np.tile(x / rms(x), int(np.ceil((n + fade) * rate / len(x))) + 1), rate)[: n + fade]
        r = np.sin(np.linspace(0, np.pi / 2, fade))
        seg = long[:n].copy()
        seg[:fade] = seg[:fade] * r + long[n:] * r[::-1]
        y += g * seg
    return F1.level_loop(y, level)


def add_shots(args: argparse.Namespace, manifest: dict) -> None:
    six, v8, own = args.six, args.v8, args.own
    dec = lambda bank, name: decode(args.ffmpeg, bank / f"{name}.ogg")  # noqa: E731
    top = {v: max((e for e in manifest["engine"][v] if e["layer"] == "off"), key=lambda e: e["rpm"])["rms"] for v in VIEWS}
    kept = [o for o in manifest["oneshots"] if not o["role"].startswith(("backfire", "pop_ext"))]
    for o in [o for o in manifest["oneshots"] if o not in kept]:
        (args.out / o["file"]).unlink()
    new: list[tuple[str, str, np.ndarray, float]] = []
    for view in VIEWS:
        made = bursts(
            [dec(six, f"oneshot_backfire_{view}_{i}") for i in (1, 2, 3, 4)],
            [dec(v8, f"oneshot_backfire_{view}_{i}") for i in (1, 2, 3, 4)],
            [dec(own, f"oneshot_backfire_{view}_{i}") for i in (1, 2, 3)],
            view,
        )
        for i, y in enumerate(made, 1):
            new.append((f"backfire_{view}", f"oneshot_backfire_{view}_{i}.ogg", y, top[view] * db(BURST_DB[view])))
    layers = {
        "gear_up_ext": [(dec(v8, "oneshot_gear_up_ext_1"), 0.052, 1.18, -9.0)],
        "gear_up_int": [(dec(six, "oneshot_gear_up_int_1"), 0.050, 1.12, -6.0), (dec(v8, "oneshot_gear_up_int"), 0.056, 1.25, -9.0)],
        "gear_down_ext": [(dec(v8, "oneshot_gear_down_ext"), 0.128, 1.1, -5.0)],
        "gear_down_int": [(dec(six, "oneshot_gear_down_int_1"), 0.090, 1.15, -4.0), (dec(v8, "oneshot_gear_down_int"), 0.130, 1.2, -7.0)],
    }
    for role, laid in layers.items():
        entries = [o for o in kept if o["role"] == role]
        for o, y in zip(entries, shifts(role, [dec(own, o["file"][:-4]) for o in entries], laid)):
            new.append((role, o["file"], y, o["gain"]))
        kept = [o for o in kept if o["role"] != role]
    # The limiter: the ignition cutting at 25 Hz, from the new cockpit's top loop
    x = decode(args.ffmpeg, args.out / "engine_int_on_8000.ogg")
    n = int(0.78 * RATE)
    gate = 0.12 + 0.88 * (0.5 + 0.5 * np.cos(2 * np.pi * 25 * np.arange(n) / RATE)) ** 2
    F1.encode_ogg(args.ffmpeg, F1.prepare_oneshot(np.resize(x, n) * gate, 0.78, 0.006, 0.035), args.out / "oneshot_limiter.ogg")
    for role, name, y, gain in new:
        peak = float(np.max(np.abs(y)))
        F1.encode_ogg(args.ffmpeg, (y / peak * 0.9).astype(np.float32), args.out / name)
        kept.append({"file": name, "role": role, "channels": 1, "seconds": round(len(y) / RATE, 3), "peak": 0.9, "gain": round(gain * peak / 0.9, 4)})
    manifest["oneshots"] = kept
    manifest["backfire"] = BACKFIRE
    manifest.pop("lift", None)

    # The skid, wind, tyre and bodywork loops, and the traction control's cut
    six_m, v8_m = (json.loads((b / "manifest.json").read_text()) for b in (six, v8))
    loop = lambda name, parts, s, level: F1.encode_ogg(args.ffmpeg, blend_loops(parts, s, level), args.out / name)  # noqa: E731
    skid = [dec(six, "skid_ext"), dec(v8, "skid_int")]
    loop("skid_ext.ogg", [(skid[0], 0.95, 1.0), (skid[1], 1.12, 0.55)], 3.1, 0.18)
    loop("skid_int.ogg", [(skid[1], 0.86, 1.0), (skid[0], 0.74, 0.5)], 3.1, 0.18)
    manifest["skid"] = {v: {"file": f"skid_{v}.ogg", "channels": 1, "rms": 0.18} for v in VIEWS}
    roll = dec(six, "tyre_rolling")
    loop("tyre_rolling.ogg", [(roll, 0.92, 1.0), (roll, 1.17, 0.6)], 3.3, 0.2)
    manifest["tyreRolling"] = {**six_m["tyreRolling"], "fsbName": None}
    loop("wind.ogg", [(dec(six, "wind"), 0.93, 1.0), (dec(six, "wind"), 1.21, 0.5)], 3.7, 0.2)
    manifest["wind"] = {**six_m["wind"], "fsbName": None}
    loop("bodywork.ogg", [(dec(six, "bodywork"), 1.05, 1.0), (dec(v8, "bodywork"), 0.93, 0.9)], 3.0, 0.2)
    a, b = six_m["bodywork"], v8_m["bodywork"]
    at = sorted({p[0] for t in (a, b) for p in t["gain"]})
    mid = [[x, round(0.5 * float(np.interp(x, *zip(*a["gain"])) + np.interp(x, *zip(*b["gain"]))), 5)] for x in at]
    manifest["bodywork"] = {"file": "bodywork.ogg", "channels": 1, "rms": 0.2, "param": "bodywork", "gain": mid, "view": {v: round(0.5 * (a["view"][v] + b["view"][v]), 4) for v in VIEWS}}
    if args.tc:
        tc_m = json.loads((args.tc / "manifest.json").read_text())["tractionControl"]
        for v in VIEWS:
            x = decode(args.ffmpeg, args.tc / tc_m["views"][v]["file"])
            loop(f"tc_{v}.ogg", [(x, 0.94, 1.0)], 2.4, 0.2)
        views = {v: {"file": f"tc_{v}.ogg", "channels": 1, "rms": 0.2} for v in VIEWS}
        manifest["tractionControl"] = {
            **views["ext"], "views": views, "gain": {"ext": 1.1, "int": 0.55}, "rate": tc_m["rate"], "release": tc_m["release"],
        }
    for key in ("tyreRolling", "wind"):
        manifest[key].pop("fsbName")


def even_orders(rows: list[tuple[float, np.ndarray, int]]) -> list[np.ndarray]:
    """Each row's loop with its engine orders at their level averaged along the revs: (rpm, loop, its whole cycles)"""
    K = 48
    level = np.zeros((len(rows), K))
    for r, (_, y, cycles) in enumerate(rows):
        p = np.abs(np.fft.rfft(y / rms(y))) ** 2
        w = max(1, int(0.12 * cycles))
        for k in range(1, K + 1):
            level[r, k - 1] = 10 * np.log10(p[max(0, k * cycles - w) : k * cycles + w + 1].sum() / len(y) ** 2 + 1e-14)
    at = np.log([rpm for rpm, _, _ in rows])
    out = []
    for r, (_, y, cycles) in enumerate(rows):
        share = np.exp(-0.5 * ((at - at[r]) / ORDERS_EVENED) ** 2)
        gain = np.clip(share @ level / share.sum() - level[r], -12, 9)
        q = np.arange(len(y) // 2 + 1) / cycles
        k = np.clip(np.round(q).astype(int), 1, K)
        near = np.clip((0.18 - np.abs(q - k)) / 0.06, 0, 1)
        z = np.fft.irfft(np.fft.rfft(y) * 10 ** (gain[k - 1] * near / 20), len(y))
        out.append(z * rms(y) / rms(z))
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--own", type=Path, required=True)
    ap.add_argument("--v8", type=Path, required=True)
    ap.add_argument("--six", type=Path, required=True)
    ap.add_argument("--tc", type=Path, help="a bank with the six's traction control per view (its tracks' effects baked in)")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--ffmpeg", default="ffmpeg")
    args = ap.parse_args()
    if args.out.resolve() in (args.own.resolve(), args.v8.resolve(), args.six.resolve()):
        raise SystemExit("--out: a folder of its own, not one of the banks read")

    manifest = json.loads((args.own / "manifest.json").read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    for f in args.own.glob("*.ogg"):
        shutil.copyfile(f, args.out / f.name)
    # The overrun's recorded flow and crackle are in the loops now: the filter no longer has to hide a clean note's top end
    manifest["loadFilter"]["coastHz"] = 9000
    sources = {
        id(SIX): Source(args.ffmpeg, args.six, SIX, [4, 8, 12, 16, 20, 24]),
        id(V8): Source(args.ffmpeg, args.v8, V8, list(range(1, 24))),
    }
    seed = 0
    for view, layer in ((v, w) for v in VIEWS for w in ("on", "off")):
        rows = []
        for e in (e for e in manifest["engine"][view] if e["layer"] == layer):
            seed += 1
            own = decode(args.ffmpeg, args.own / e["file"])
            rows.append((e, mix_loop(own, e["rpm"], view, layer, manifest, sources, seed)))
        # (not the free-running idle, whose revs wander: it has no whole number of samples to a cycle)
        held = [r for r in rows if len(r[1]) < 5 * RATE]
        evened = even_orders([(e["rpm"], y, int(round(len(y) * e["rpm"] / 120 / RATE))) for e, y in held])
        done = {e["file"]: y for (e, _), y in zip(held, evened)}
        for e, y in rows:
            F1.encode_ogg(args.ffmpeg, F1.level_loop(done.get(e["file"], y), e["rms"]), args.out / e["file"])
    add_shots(args, manifest)
    manifest["source"] = (
        "The LC-GT3's own engine (Engine Simulator by AngeTheGreat, MIT, via engine-sim-unity-audio, MIT) mixed with recordings from "
        "Pessio Garage's Euro NASCAR and iballobar13's Ligier JS P4, used with permission: scripts/audio/mix_lc_gt3_bank.py"
    )
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    print(f"{args.out}: {len(list(args.out.glob('*.ogg')))} files, {sum(f.stat().st_size for f in args.out.glob('*')) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
