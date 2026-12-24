#!/usr/bin/env python3
"""
Two voices of the LC-GT3's own for its sound bank, mixed from the recorded layers alone.

`mix_lc_gt3_bank.py` lays the recordings under the LC-GT3's simulated engine. Here the simulated engine is not heard: its
loops only say where each firing falls, and everything audible is the Ligier JS P4's and the Euro NASCAR's recordings,
locked to that crank as there, then given a character neither has: a front-engined V8 GT3 with a pipe out through each
sill.

- **Two pipes.** Each loop is stereo: a bank of cylinders a side, the two sides weighting the two cars differently and
  taking their noise from different cycles, their engine orders in step (so nothing beats, and in mono nothing cancels).
- **Formants of its own.** A layer is read from the recording made at other revs than the ones asked (`formant`): above 1
  the recording is slowed to our note and its resonances come down with it.
- **Its own balance and resonances**, cockpit and outside apart (`tilt`, `peaks`), and some saturation.
- **Its own overrun**: a deep thump and a run of small bangs, side to side, in place of the two cars' bursts.
- **Its own gear changes**: recorded ones slowed, a bang through the pipes on the way up, a thud on the way down.

The gear whine and the final drive's are recorded too, from the Euro NASCAR's own transmission recording, in place of
the present bank's synthesized loops (`recorded_whine`). The traction control is the present bank's (the Ligier's). The
base game's own recordings are left out (`own_recordings_only`): skid, wind and tyre rolling, which the game then plays
its own way, and the Ligier's half of the bodywork loop.

  uv run --python 3.14 --no-project --with numpy --with scipy --with fsb5 python3 -P scripts/audio/mix_lc_gt3_voice.py \
    --voice B --own <lc-gt3 bank> --present <the mixed bank> --v8 <euronascar bank> --six <ligier-jsp4 bank> \
    --v8-fmod <pg_euronascar.bank> --out <dir>
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("mix_lc_gt3_bank", HERE / "mix_lc_gt3_bank.py")
assert _spec and _spec.loader
M = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(M)
F1 = M.F1
RATE = M.RATE


def _script(name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The recorded whine: Pessio Garage's Euro NASCAR `transmission` sample, its strongest tone and the two stretches of it
# (s) the flanks are cut from; levels as the synthesized loops it takes the place of (RMS), trimmed so that the whine
# alone, played by the game's player, is as loud (A-weighted) as theirs was (`WHINE_TRIM_DB`)
# (its `TRANNY_MED_ON`: the bank's sample named `transmission` is the base game's, carried by many authors' banks)
WHINE_SAMPLE = "TRANNY_MED_ON"
WHINE_HZ = 1680.0
WHINE_FROM_S = {"drive": 0.0, "coast": 1.0}
WHINE_LOOP_S = 1.0
# The tone and its two harmonics lifted out of the recording's hiss (Hz, dB, Q)
WHINE_PEAKS = [(WHINE_HZ, 9.0, 6.0), (2 * WHINE_HZ, 7.0, 8.0), (3 * WHINE_HZ, 5.0, 10.0)]
WHINE_RMS = {"drive": 0.0696, "coast": 0.0692, "final_on": 0.035, "final_off": 0.028}
WHINE_TRIM_DB = {"ext": -0.3, "int": -0.2, "final": 0.0}
# Both sides of a loop at a lower Vorbis quality than one side alone: the bank stays under the sound suite's 3.4 MB
STEREO_QUALITY = 3

# A layer: (recordings, names along the revs, engine orders dB, everything else dB, formant low revs, formant at the top,
# left dB, right dB)
Layer = tuple[str, list[str], float, float, float, float, float, float]

# The cockpit's driver sits on the left, over that pipe
VOICES: dict[str, dict] = {
    # Close to the present mix: its spectrum, a little more weight and bite
    "A": {
        "layers": {
            ("ext", "on"): [
                ("six", ["3606a", "5787a", "6486a", "7509c"], -1.0, -3.0, 1.04, 0.98, 0.0, -3.0),
                ("v8", ["mustang3000", "mustang5000", "7000"], -2.0, -4.0, 1.06, 1.0, -3.0, 0.0),
            ],
            ("int", "on"): [
                ("six", ["10 EngB_03829", "bmw_m4_gt4_int", "7348c"], -1.0, -3.0, 1.04, 0.98, 0.0, -3.0),
                ("v8", ["3000intE", "5000INTEUP", "8000INTO"], -2.0, -4.0, 1.06, 1.0, -2.0, -1.0),
            ],
            ("ext", "off"): [
                ("six", ["7 ExhL_02462", "3606a", "bmw_m4_gt4_ext_far", "m2_high5"], -3.0, 0.0, 1.06, 1.0, 0.0, -3.0),
                ("v8", ["mustang3000", "5000INTEOFF", "7000"], 0.0, 1.0, 1.08, 1.0, -3.0, 0.0),
            ],
            ("int", "off"): [
                ("six", ["7 EngB_02462", "4198c", "bmw_m240i_int_high"], -4.0, -2.0, 1.06, 1.0, 0.0, -3.0),
                ("v8", ["3000intEOFF", "5000INTEOFF"], 0.0, 1.0, 1.08, 1.0, -2.0, -1.0),
            ],
        },
        # Against the present mix's spectrum (dB at Hz)
        "tilt": {"ext": [(60, 1), (160, 2.5), (400, 0), (1000, -0.5), (2500, 1.5), (6000, 0)],
                 "int": [(60, 2), (140, 2.5), (400, 0), (1000, -1), (2500, 1.5), (6000, -1)]},
        "peaks": {"ext": [(105, 2.5, 2.0), (1650, 2.0, 2.5)], "int": [(85, 3.0, 1.8), (1900, 1.5, 2.0)]},
        "drive": {"on": 1.3, "off": 1.1},
        "overrun": {"thump": 0.8, "crackles": (5, 9), "level_db": {"ext": 3.0, "int": 1.0}},
        "shift_rate": 0.95,
    },
    # Bolder: slower recordings (a bigger, deeper engine), the cross-plane V8's rumble up, hard pipes and more drive
    "B": {
        "layers": {
            ("ext", "on"): [
                ("v8", ["mustang3000", "mustang5000", "7000", "8000INTO"], 0.0, -2.0, 1.30, 1.08, 0.0, -2.0),
                ("six", ["3606a", "4198c", "5787a", "7509c"], -2.0, -4.0, 1.22, 1.02, -5.0, 0.0),
                ("v8", ["700front", "7000"], -8.0, -6.0, 0.85, 0.85, -1.0, -1.0),
            ],
            ("int", "on"): [
                ("v8", ["3000intE", "5000INTEUP", "8000INTO"], 0.0, -2.0, 1.28, 1.06, 0.0, -2.0),
                ("six", ["7 EngB_02462", "10 EngB_03829", "bmw_m4_gt4_int", "7348c"], -2.0, -4.0, 1.20, 1.0, -4.0, 0.0),
            ],
            ("ext", "off"): [
                ("v8", ["mustang3000", "5000INTEOFF", "7000"], 0.0, 3.0, 1.30, 1.10, 0.0, -2.0),
                ("six", ["7 ExhL_02462", "10 ExhL_03829", "12 ExhL_04920", "bmw_m4_gt4_ext_far"], -4.0, -1.0, 1.20, 1.05, -4.0, 0.0),
            ],
            ("int", "off"): [
                ("v8", ["3000intEOFF", "5000INTEOFF"], 0.0, 2.0, 1.30, 1.10, 0.0, -2.0),
                ("six", ["7 EngB_02462", "10 EngB_03829", "12 EngB_04920"], -5.0, -2.0, 1.20, 1.05, -4.0, 0.0),
            ],
        },
        "tilt": {"ext": [(60, 3), (130, 5), (300, 1), (600, -2), (1200, -1.5), (2200, 3), (4000, 1), (8000, -2)],
                 "int": [(60, 4), (120, 5), (300, 0), (700, -3), (1500, 0), (2500, 2), (6000, -3)]},
        "peaks": {"ext": [(92, 4.0, 2.2), (215, 3.0, 2.5), (1450, 3.5, 3.0), (2900, 2.5, 3.0)],
                  "int": [(72, 5.0, 2.0), (165, 3.0, 2.5), (2100, 2.5, 2.5)]},
        "drive": {"on": 2.2, "off": 1.7},
        "overrun": {"thump": 1.0, "crackles": (9, 16), "level_db": {"ext": 4.5, "int": 2.0}},
        "shift_rate": 0.82,
    },
}


def db(x: float) -> float:
    return M.db(x)


def power_bands(y: np.ndarray) -> np.ndarray:
    """Third-octave levels of a stereo loop's power (dB of the whole)"""
    p = sum(10 ** (M.band_levels(y[:, c]) / 10) for c in range(y.shape[1])) / y.shape[1]
    return 10 * np.log10(p + 1e-14)


def to_target(y: np.ndarray, manifest: dict, view: str, layer: str, rpm: float, tilt: list[tuple[float, float]]) -> np.ndarray:
    """The present mix's `to_target` with the voice's tilt on it, one EQ for both sides"""
    table = np.array(M.TARGET[(view, layer)], float)
    hz, gain = zip(*tilt)
    want = (
        np.array([np.interp(rpm, M.TARGET_RPM, table[:, i]) for i in range(len(M.BANDS))])
        + np.interp(np.log2(M.BANDS), np.log2(hz), gain)
        - M.player_db(manifest, view, layer, rpm)
    )
    n = len(y)
    f = np.fft.rfftfreq(n, 1 / RATE)
    near = [np.exp(-0.5 * ((np.arange(len(M.BANDS)) - i) / 1.6) ** 2) for i in range(len(M.BANDS))]
    for _ in range(3):
        power = 10 ** (power_bands(y) / 10)
        off = np.array([10 * np.log10(np.sum(w * 10 ** (want / 10)) / np.sum(w * power)) for w in near])
        eq = np.clip(M.TARGET_SHARE * off, -M.EQ_LIMIT_DB, M.EQ_LIMIT_DB)
        eq -= np.average(eq, weights=power)
        g = 10 ** (np.interp(np.log2(np.maximum(f, 20)), np.log2(M.BANDS), eq) / 20) * np.clip((f - 22) / 12, 0, 1)
        y = np.fft.irfft(np.fft.rfft(y, axis=0) * g[:, None], n, axis=0)
    return y


def resonate(y: np.ndarray, peaks: list[tuple[float, float, float]]) -> np.ndarray:
    """A loop through peaking filters as if it had run through them for ever (no seam): (Hz, dB, Q)"""
    f = np.fft.rfftfreq(len(y), 1 / RATE)
    g = sum(M.biquad_db(f, "peaking", hz, gain, q) for hz, gain, q in peaks)
    return np.fft.irfft(np.fft.rfft(y, axis=0) * 10 ** (g[:, None] / 20), len(y), axis=0)


def saturate(y: np.ndarray, drive: float) -> np.ndarray:
    """Soft clipping a little off centre (even harmonics too), sample by sample, so a loop stays a loop"""
    peak = float(np.percentile(np.abs(y), 99.5)) + 1e-12
    bias = 0.12
    z = np.tanh(drive * y / peak + bias) - np.tanh(bias)
    z -= z.mean(axis=0, keepdims=True)
    return z * (M.rms(y) / M.rms(z))


def mix_loop(own: np.ndarray, rpm: float, view: str, layer: str, sources: dict, voice: dict, seed: int) -> np.ndarray:
    """A loop of one view and layer at `rpm`, stereo, before its balance"""
    n = len(own)
    own = own - own.mean()
    # The simulated engine only as the clock: its cycles, and where in one it fires
    phi, total = M.phase_track(own, M.cycle_rate(own, rpm / 120, [4, 8, 12, 16]), 8, bw=10.0, smooth_hz=6.0)
    cycles = int(round(total))
    phase = phi * (cycles / total)
    y, k = M.lock(own, total * RATE / n, 8)
    ref = M.mean_cycle(M.split(y, k)[0])
    crank = [np.zeros(cycles * M.M), np.zeros(cycles * M.M)]
    top = float(np.clip(np.log(rpm / 1900) / np.log(8000 / 1900), 0, 1))
    for j, (which, names, on_db, rest_db, low, high, left, right) in enumerate(voice["layers"][(view, layer)]):
        src = sources[which]
        for name, share in src.chain(names, rpm * (low + (high - low) * top)):
            s_on, s_rest, s_cycles = src.loops[name]
            # The same cycles of the orders both sides, other cycles of everything else
            a, b = M.shuffle(s_on, s_rest, s_cycles, cycles, np.random.default_rng([seed, j, 1]))
            _, c = M.shuffle(s_on, s_rest, s_cycles, cycles, np.random.default_rng([seed, j, 2]))
            turn = M.in_step(a, ref)
            for side, noise, gain in ((0, b, left), (1, c, right)):
                crank[side] += share * db(gain) * np.roll(db(on_db) * a + db(rest_db) * noise, turn)
    return np.stack([M.read_at(x, phase, M.M * cycles / n) for x in crank], axis=1)


def level_loop(y: np.ndarray, target: float) -> np.ndarray:
    """Both sides by one gain to `target` RMS a side, the rare peak rounded off"""
    y = y - y.mean(axis=0, keepdims=True)
    y = y * (target / M.rms(y))
    if np.max(np.abs(y)) > 0.9:
        knee, ceiling = 0.72, 0.9
        above = np.maximum(0.0, np.abs(y) - knee)
        y = np.sign(y) * np.minimum(np.abs(y), knee + (ceiling - knee) * np.tanh(above / (ceiling - knee)))
        y *= target / M.rms(y)
    # The loop starts where both sides cross near nothing: the least of a step at the wrap once encoded
    at = int(np.argmin(np.abs(y).sum(axis=1) + np.abs(y - np.roll(y, 1, axis=0)).sum(axis=1)))
    return np.clip(np.roll(y, -at, axis=0), -0.98, 0.98)


def encode(ffmpeg: str, x: np.ndarray, path: Path) -> None:
    x = x if x.ndim == 2 else x[:, None]
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", str(x.shape[1]),
         "-i", "pipe:0", "-c:a", "libvorbis", "-q:a", str(STEREO_QUALITY), str(path)],
        input=np.clip(x, -1, 1).astype("<f4").tobytes(), check=True,
    )


# ---- Overrun and gear changes -----------------------------------------------------------------------------------------


def bangs(samples: list[np.ndarray]) -> list[np.ndarray]:
    """The single bangs of some bursts, each about its own loudness"""
    out = []
    for x in samples:
        starts = M.onsets(x) or [0]
        for i, at in enumerate(starts):
            end = min(starts[i + 1] if i + 1 < len(starts) else len(x), at + int(0.16 * RATE))
            seg = x[at:end].copy()
            if len(seg) > int(0.012 * RATE):
                fade = min(len(seg) // 3, int(0.02 * RATE))
                seg[-fade:] *= np.linspace(1, 0, fade)
                seg[:24] *= np.linspace(0, 1, 24)
                out.append(seg / M.loudest(seg, 0.02))
    return out


def lay(y: np.ndarray, seg: np.ndarray, at: int, level: float, pan: float) -> None:
    """`seg` into the stereo `y` at `at`, `pan` 0 (left) to 1 (right)"""
    m = min(len(seg), len(y) - at)
    if m > 0:
        y[at : at + m, 0] += level * np.cos(pan * np.pi / 2) * seg[:m]
        y[at : at + m, 1] += level * np.sin(pan * np.pi / 2) * seg[:m]


def overrun(pool: list[np.ndarray], view: str, voice: dict) -> list[np.ndarray]:
    """The LC-GT3's lift: a deep thump out of one pipe, then a run of small bangs from side to side that thins out"""
    spec = voice["overrun"]
    rng = np.random.default_rng(101 if view == "ext" else 103)
    wide = 0.35 if view == "ext" else 0.2
    out = []
    for k in range(M.BURSTS):
        y = np.zeros((int(rng.uniform(0.9, 1.35) * RATE), 2))
        side = k % 2
        thump = M.resample(pool[int(rng.integers(len(pool)))], rng.uniform(0.6, 0.74))
        lay(y, thump, 0, spec["thump"] / max(1e-9, M.loudest(thump, 0.02)), 0.5 + (side * 2 - 1) * wide * 0.6)
        at = rng.uniform(0.06, 0.12)
        gap = rng.uniform(0.022, 0.04)
        for i in range(int(rng.integers(*spec["crackles"]))):
            side ^= 1
            seg = M.resample(pool[int(rng.integers(len(pool)))], rng.uniform(0.9, 1.25))
            lay(y, seg, int(at * RATE), rng.uniform(0.22, 0.6) * (1 - 0.03 * i), 0.5 + (side * 2 - 1) * wide)
            at += gap * rng.uniform(0.6, 1.8)
            gap *= 1.09
        if k % 3 == 0:
            last = M.resample(pool[int(rng.integers(len(pool)))], rng.uniform(0.7, 0.85))
            lay(y, last, int((at + 0.05) * RATE), 0.6 * spec["thump"], 0.5 - (k % 2 * 2 - 1) * wide)
        t = np.arange(len(y)) / RATE
        y *= (np.clip((len(y) / RATE - t) / 0.15, 0, 1) * np.clip(t / 0.002, 0, 1))[:, None]
        lo, hi = (55, 8000) if view == "ext" else (40, 4500)
        y = np.stack([M.filt(y[:, c], lo, hi) for c in (0, 1)], axis=1)
        out.append(y / max(M.loudest(y[:, 0]), M.loudest(y[:, 1])))
    return out


def shift(role: str, i: int, rec: dict, pool: list[np.ndarray], thud: np.ndarray, voice: dict) -> np.ndarray:
    """One gear change: a recorded one slowed, the other car's over it, a bang through the pipes (up) or a thud (down)"""
    rng = np.random.default_rng([len(role), sum(map(ord, role)), i])
    view = role.rsplit("_", 1)[1]
    up = "up" in role
    rate = voice["shift_rate"] * rng.uniform(0.94, 1.06)
    first, second = (rec["six"], rec["v8"]) if (i % 2 == 0) == up else (rec["v8"], rec["six"])
    a = M.resample(first[i % len(first)], rate)
    b = M.resample(second[i % len(second)], rate * rng.uniform(1.04, 1.18))
    y = np.zeros((int(0.42 * RATE), 2))
    a, b = a[: len(y)], b[: len(y) - int(0.03 * RATE)]
    lay(y, a, 0, 1.0 / M.loudest(a, 0.05), 0.46)
    lay(y, b, int(rng.uniform(0.008, 0.025) * RATE), 0.45 / M.loudest(b, 0.05), 0.6)
    if up:
        # The ignition cut's unburnt charge, out of the sills
        seg = M.resample(pool[int(rng.integers(len(pool)))], rng.uniform(0.72, 0.9))
        lay(y, seg, int(rng.uniform(0.035, 0.06) * RATE), 0.9 if view == "ext" else 0.5, 0.3 if i % 2 else 0.7)
    else:
        start = int(np.argmax(np.abs(thud)))
        seg = M.resample(thud[max(0, start - 96) : start + int(0.12 * RATE)], rng.uniform(0.6, 0.75))
        seg = seg * np.exp(-np.arange(len(seg)) / (0.035 * RATE))
        lay(y, M.filt(seg, None, 900), int(rng.uniform(0.02, 0.04) * RATE), 0.8 / max(1e-9, M.loudest(M.filt(seg, None, 900), 0.05)), 0.5)
    n = int(0.08 * RATE)
    y[-n:] *= np.linspace(1, 0, n)[:, None]
    y[:48] *= np.linspace(0, 1, 48)[:, None]
    return np.stack([M.filt(y[:, c], 45, 9000 if view == "ext" else 4800) for c in (0, 1)], axis=1)


def one_shots(args: argparse.Namespace, manifest: dict, voice: dict) -> None:
    dec = lambda bank, name: M.decode(args.ffmpeg, bank / f"{name}.ogg")  # noqa: E731
    six, v8, present = args.six, args.v8, args.present
    pools = {
        view: bangs([dec(six, f"oneshot_backfire_{view}_{i}") for i in (1, 2, 3, 4)]
                    + [dec(v8, f"oneshot_backfire_{view}_{i}") for i in (1, 2, 3, 4)])
        for view in M.VIEWS
    }
    thud = dec(v8, "bodywork")
    top = {v: max((e for e in manifest["engine"][v] if e["layer"] == "off"), key=lambda e: e["rpm"])["rms"] for v in M.VIEWS}
    recorded = {
        ("up", "int"): {"six": ["oneshot_gear_up_int_1", "oneshot_gear_up_int_2"], "v8": ["oneshot_gear_up_int"]},
        ("up", "ext"): {"six": ["oneshot_gear_up_int_1", "oneshot_gear_up_int_2"], "v8": ["oneshot_gear_up_ext_1"]},
        ("down", "int"): {"six": ["oneshot_gear_down_int_1"], "v8": ["oneshot_gear_down_int"]},
        ("down", "ext"): {"six": ["oneshot_gear_down_int_1"], "v8": ["oneshot_gear_down_ext"]},
    }
    made = {view: overrun(pools[view], view, voice) for view in M.VIEWS}
    count: dict[str, int] = {}
    for o in manifest["oneshots"]:
        role = o["role"]
        i = count.get(role, 0)
        count[role] = i + 1
        if role.startswith("gear_"):
            _, way, view = role.split("_")
            rec = {car: [dec({"six": six, "v8": v8}[car], nm) for nm in names] for car, names in recorded[(way, view)].items()}
            y = shift(role, i, rec, pools[view], thud, voice)
            # As loud as the present bank's change it takes the place of
            was = M.loudest(dec(present, o["file"][:-4]), 0.05) * o["gain"]
        elif role.startswith("backfire_"):
            view = role.rsplit("_", 1)[1]
            y = made[view][i % len(made[view])]
            was = top[view] * db(voice["overrun"]["level_db"][view])
        else:
            continue
        peak = float(np.max(np.abs(y)))
        y = y / peak * 0.9
        o["gain"] = round(was / max(M.loudest(y[:, 0], 0.05 if role.startswith("gear_") else 0.2), 1e-9), 4)
        o.update(channels=2, seconds=round(len(y) / RATE, 3), peak=0.9)
        encode(args.ffmpeg, y, args.out / o["file"])


def own_recordings_only(args: argparse.Namespace, manifest: dict) -> None:
    """Out with the base game's own recordings, which many unrelated authors' banks carry (compared by content): the
    skid, the wind and the tyres' rolling, for which the game has its own sound where a bank has none; and the bodywork
    loop as the Euro NASCAR's alone, whose recording no other bank has"""
    gone = []
    for key in ("skid", "wind", "tyreRolling"):
        spec = manifest.pop(key, None) or {}
        gone += [spec["file"]] if "file" in spec else [v["file"] for v in spec.values()]
    for name in gone:
        (args.out / name).unlink(missing_ok=True)
    theirs = json.loads((args.v8 / "manifest.json").read_text())["bodywork"]
    shutil.copyfile(args.v8 / theirs["file"], args.out / "bodywork.ogg")
    manifest["bodywork"] = {**{k: v for k, v in theirs.items() if k != "fsbName"}, "file": "bodywork.ogg"}


def recorded_whine(args: argparse.Namespace, manifest: dict) -> None:
    """The gear pairs' mesh (outside and cockpit) and the final drive from one recording, pitched by the gearbox: the
    player plays a pair at the input shaft's speed over its `shaftHz`, so each gear's teeth set how high it sings"""
    P = _script("port_ac_bank")
    car = _script("synth_lc_gt3_bank")
    items, _ = P.load_fsbs_from_bank(args.v8_fmod)
    fsb, sample = next((f, s) for f, s in items if s.name == WHINE_SAMPLE)
    x, _rate = P.decode_sample(fsb, sample, target_sr=RATE)
    # The whine alone: no rumble under it to be pitched up with it, and nothing high enough to fold over at three times
    # the speed
    x = M.filt(P.ensure_2d(x).mean(axis=1), 500, 6500, 4)

    def loop(at_s: float, level: float, speed: float = 1.0) -> np.ndarray:
        part = x[int(at_s * RATE) : int((at_s + WHINE_LOOP_S + 0.6) * RATE)]
        y = P.make_seamless_loop(part[:, None].astype(np.float32), WHINE_LOOP_S, 0.2, RATE)[:, 0].astype(np.float64)
        y = resonate(y[:, None], WHINE_PEAKS)[:, 0]
        if speed != 1.0:
            y = M.resample(np.tile(y, 3), speed)
            third = len(y) // 3
            y = y[third : 2 * third]
        return F1.level_loop(y, level, peak_ceiling=0.8)

    for f in [*args.out.glob("mesh_*.ogg"), *args.out.glob("trans_*.ogg")]:
        f.unlink()
    for view, key, reduction in (("ext", "gearMesh", 1.0), ("int", "gearMeshInt", car.COCKPIT_INPUT_REDUCTION)):
        for flank in ("drive", "coast"):
            y = loop(WHINE_FROM_S[flank], WHINE_RMS[flank] * db(WHINE_TRIM_DB[view]))
            F1.encode_ogg(args.ffmpeg, y, args.out / f"whine_{flank}_{view}.ogg")
        manifest[key]["gears"] = [
            {"shaftHz": round(WHINE_HZ / (teeth * reduction), 3), "drive": f"whine_drive_{view}.ogg", "coast": f"whine_coast_{view}.ogg"}
            for teeth in car.GEAR_TEETH
        ]
    # The final drive's mesh turns at the road's speed, far lower: the recording at half speed, whose tone is that
    # mesh's at this many km/h
    mesh_hz_at_180 = 180 / car.KMH_PER_RADS / (2 * np.pi) * car.RING_TEETH
    speed = round(180 * 0.5 * WHINE_HZ / mesh_hz_at_180, 1)
    manifest["transmission"] = []
    for layer, flank in (("on", "drive"), ("off", "coast")):
        y = loop(WHINE_FROM_S[flank], WHINE_RMS[f"final_{layer}"] * db(WHINE_TRIM_DB["final"]), speed=0.5)
        F1.encode_ogg(args.ffmpeg, y, args.out / f"whine_final_{layer}.ogg")
        manifest["transmission"].append(
            {"file": f"whine_final_{layer}.ogg", "layer": layer, "drivetrainSpeed": speed, "channels": 1, "rms": round(M.rms(y), 4)}
        )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--voice", choices=sorted(VOICES), required=True)
    ap.add_argument("--own", type=Path, required=True)
    ap.add_argument("--present", type=Path, required=True)
    ap.add_argument("--v8", type=Path, required=True)
    ap.add_argument("--six", type=Path, required=True)
    ap.add_argument("--v8-fmod", type=Path, required=True, help="the Euro NASCAR's own FMOD bank, for its transmission recording")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--ffmpeg", default="ffmpeg")
    args = ap.parse_args()
    if args.out.resolve() in (p.resolve() for p in (args.own, args.present, args.v8, args.six)):
        raise SystemExit("--out: a folder of its own, not one of the banks read")
    voice = VOICES[args.voice]
    manifest = json.loads((args.present / "manifest.json").read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    for f in args.present.glob("*.ogg"):
        shutil.copyfile(f, args.out / f.name)
    sources = {
        "six": M.Source(args.ffmpeg, args.six, M.SIX, [4, 8, 12, 16, 20, 24]),
        "v8": M.Source(args.ffmpeg, args.v8, M.V8, list(range(1, 24))),
    }
    seed = 0
    for view, layer in ((v, w) for v in M.VIEWS for w in ("on", "off")):
        rows = []
        for e in (e for e in manifest["engine"][view] if e["layer"] == layer):
            seed += 1
            own = M.decode(args.ffmpeg, args.own / e["file"])
            y = mix_loop(own, e["rpm"], view, layer, sources, voice, seed)
            y = saturate(y, voice["drive"][layer])
            y = to_target(y, manifest, view, layer, e["rpm"], voice["tilt"][view])
            rows.append((e, resonate(y, voice["peaks"][view])))
        # (not the free-running idle, whose revs wander)
        held = [r for r in rows if len(r[1]) < 5 * RATE]
        sides = [
            M.even_orders([(e["rpm"], y[:, c], int(round(len(y) * e["rpm"] / 120 / RATE))) for e, y in held]) for c in (0, 1)
        ]
        done = {e["file"]: np.stack([sides[0][i], sides[1][i]], axis=1) for i, (e, _) in enumerate(held)}
        for e, y in rows:
            encode(args.ffmpeg, level_loop(done.get(e["file"], y), e["rms"]), args.out / e["file"])
            e["channels"] = 2
    one_shots(args, manifest, voice)
    recorded_whine(args, manifest)
    own_recordings_only(args, manifest)
    # The limiter: the ignition cutting, from the new cockpit's top loop
    x = M.decode(args.ffmpeg, args.out / "engine_int_on_8000.ogg")
    n = int(0.78 * RATE)
    gate = 0.12 + 0.88 * (0.5 + 0.5 * np.cos(2 * np.pi * 25 * np.arange(n) / RATE)) ** 2
    F1.encode_ogg(args.ffmpeg, F1.prepare_oneshot(np.resize(x, n) * gate, 0.78, 0.006, 0.035), args.out / "oneshot_limiter.ogg")
    manifest["source"] = (
        f"The LC-GT3's voice {args.voice}, mixed from recordings of Pessio Garage's Euro NASCAR and iballobar13's Ligier JS P4, "
        "used with permission, on the timing of its own simulated engine: scripts/audio/mix_lc_gt3_voice.py"
    )
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    print(f"{args.out}: voice {args.voice}, {sum(f.stat().st_size for f in args.out.glob('*')) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
