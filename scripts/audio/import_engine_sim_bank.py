#!/usr/bin/env python3
"""
Turns an Engine Simulator loop bank into a LibreCorsa sound bank (`manifest.json` + mono Ogg Vorbis loops and
one-shots, the format `lc26-audio.ts` plays).

The loops come from engine-sim-unity-audio (https://github.com/Vangardo/engine-sim-unity-audio), which holds Engine
Simulator on its dynamometer at each rpm and throttle and writes a seamless whole-cycle loop:

  <bank>/rpm_####/load_###.wav     48 kHz mono, one per rpm row and load column

The full-load column becomes the `on` layer and the closed-throttle column the `off` (overrun) layer. Engine Simulator
records the exhaust outside the car, which is the `ext` view as it is; the `int` view is the same loop through the
cabin's transfer function (bulkhead and tunnel modes, the bonnet air box, the cabin's high-frequency loss), applied
circularly so each loop still closes on itself. The loops are levelled on fixed loudness ramps (`ON_RMS`, `OFF_RMS`)
that keep engine-sim's own on/off gap, so render the bank with the leveler off (the macOS patch in
`engine-sim/runtime-patches/` makes `levelerMaxGain`/`levelerMinGain` reach it) at `ENGINE_AUDIO_SYNTH_VOLUME=0.0015`.
The gear whine and final drive come from `synth_lc_gt3_bank.py`'s transaxle model, and the limiter is a 25 Hz stutter
of the top interior loop.

With `--drive` the up-shift one-shots are cut from a DriveRecorder `--hold` take of the drive trace (the ignition cut
simulated by Engine Simulator itself), one per gear change and view, each over our own synthesised dog-ring clack; the
down-shift one-shots carry no engine (the loops play the blip at the physics' revs), only that clack as the clutch
comes home and, on half of them, a short crackle of exhaust pops. The manifest's shift is `throttleCut` (the player
shuts the throttle through the cut, lifts it by the blip and plays the one-shots as they are: no dip of its own).
Without it the shift, backfire and pop one-shots are `synth_lc_gt3_bank.py`'s shapes.

With `--idle-take` the overrun layer's row at the physics' idle (`--idle-rpm`, 2047) is a long loop of a free-running
idle (DriveRecorder `--free-idle`) instead of the dynamometer's held one: the engine hunts about its idle and no two
combustions burn alike, where the held loop repeats one steady note.

With `--granular ON OFF` (DriveRecorder `--sweep` takes on load and on the overrun, and an `--idle-take`, all
recorded with the crank's angle) the bank also carries the engine as rev sweeps cut into engine cycles, the
manifest's `granular` section: where the browser can, the player reads them cycle by cycle at the revs
(`granular-engine.ts`) with both layers turning in step, so a blip or a lift is one engine changing load, not two
recordings crossfading. The loops stay as the fallback.

Round 4 (docs/cars/lc-gt3.md) added, and the bank uses: `--coast-air DB`, our own exhaust-flow noise on the overrun
loops, gated by their firing pulses, so the coast is not one clean note; `--transaxle`, the transaxle as one mesh layer
per gear pair and the final drive (`synth_lc_gt3_bank.add_transaxle`, the manifest's `gearMesh`) in place of the one
gear-whine loop; `--thud EXT INT`, the dogs engaging under every shift. The other round-4 options (other coast
treatments, backfires, the valvetrain, a cockpit rendered from the intake and the block) were blind-tested and not
used; their help says so. Without these options the bank is built as before, file for file.

Round 5 added: `--mesh-speed DB` (with `--transaxle`), each gear pair's mesh following its input shaft's speed and
turning with the driveshafts while the clutch slips (the manifest's `gearMesh.speedLevel` and each pair's `ratio`);
`--load-air DB`, the `--coast-air` flow noise on the full-load loops too; `--stereo-int BANK IDLE_TAKE`, the cockpit's
engine loops in two channels from `engine_sim_dry_mix.py --stereo` outputs of the same takes. The bank and takes
themselves can come from `engine_sim_dry_mix.py` (Engine Simulator's exhaust mixed outside the simulator from dry
takes), which writes them in the layout read here.

Round 6 added, and the bank uses: `--cockpit-transaxle` (with `--transaxle`), the cockpit's own gear pairs
(`synth_lc_gt3_bank.add_cockpit_transaxle`, the manifest's `gearMeshInt`): the gear pack behind a 15:23 step-down at its input,
finer teeth, no pulse-gated impact noise and a 2.5 kHz low-pass, at a lower cockpit level, with the final drive's
cockpit level lowered too. The outside's transaxle is unchanged.

Usage:
  uv run --python 3.14 --no-project --with numpy --with scipy \
    python3 -P scripts/audio/import_engine_sim_bank.py <GeneratedBanks/lc-gt3> [--out public/cars/lc-gt3/audio]
    [--ffmpeg ffmpeg] [--limiter-rpm 8000] [--preview <dir>] [--drive <Drives/hold.wav> [--cut-s 0.07]]
    [--loop-seconds 2.6] [--idle-take <Drives/free-idle.wav> [--idle-rpm 2047]] [--granular <on.wav> <off.wav>]
    [--coast-air -6] [--transaxle [--mesh-speed 6] [--cockpit-transaxle]] [--thud -4 4] [--load-air -6] [--stereo-int <bank> <idle.wav>]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import re
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
from scipy import signal

HERE = Path(__file__).resolve().parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


F1 = _load("synth_f1_2025_bank")
LC = _load("synth_lc_gt3_bank")
RATE = F1.RATE
rms = F1.rms

ON_RMS = (0.150, 0.215)
# The overrun (and idle) loops sit 5.5 dB under full load at idle and 4.4 dB at the top: Engine Simulator puts them
# 12-19 dB under, the AMG GT3's recorded bank 9 dB at idle and level at the top
OFF_RMS = (0.080, 0.130)

# The control unit's shift: the physics' 70 ms ignition cut on an up-shift with the throttle open (AmgGt3Config.ts,
# which the LC-GT3 shares), and on a down-shift the blip as the loops hear it: half open over 40 ms (a drive-by-wire
# throttle's slew), held to 90 ms and shut by 130 ms, inside the published 80-250 ms blips of 20-70 % opening. The
# physics' own blip (73 % in 10 ms) sets the revs; this one only sets how much of the on-load layer plays over them
SHIFT = {
    "style": "sequential",
    "cutS": 0.07,
    "throttleCut": True,
    "blip": {"level": 0.5, "riseS": 0.04, "holdS": 0.09, "endS": 0.13},
}


# The backfire's gate, as a race car's overrun is heard: one burst per lift from 75 % pedal or more down to 35 % or
# less, from 4500 rpm up; its level falls as the pedal comes back in (it is the unburnt fuel of the closed throttle),
# with four in five lifts heard, a random pitch of up to 2.5 semitones outside (1.5 in the cockpit: the bursts there
# are mostly the cabin's resonance); each variant has its own level (`backfire_shots`) [design]. Tried in round 4 and
# rejected in blind tests (docs/cars/lc-gt3.md, "Round 4"): the bank ships without it
BACKFIRE = {
    "triggerGas": 0.75,
    "maxGas": 0.35,
    "minRpm": 4500,
    "maxRpm": 9000,
    "throttleGain": {
        "ext": [[0.0, 1.0], [0.15, 0.95], [0.3, 0.7], [0.45, 0.35], [0.6, 0.1], [0.75, 0.0], [1.0, 0.0]],
        "int": [[0.0, 1.0], [0.15, 0.9], [0.3, 0.6], [0.45, 0.25], [0.6, 0.05], [0.75, 0.0], [1.0, 0.0]],
    },
    "chance": {"ext": 0.8, "int": 0.8},
    "pitchJitterSt": {"ext": 2.5, "int": 1.5},
}


def read_wav(path: Path, channel: int | None = None) -> np.ndarray:
    """Mono (channels averaged), or one `channel` of a multi-channel WAV"""
    with wave.open(str(path), "rb") as w:
        sr, ch, sw, n = w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        x = np.frombuffer(raw, "<i2").astype(np.float64) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, "<i4").astype(np.float64) / 2147483648.0
    else:
        raise SystemExit(f"{path}: {sw * 8}-bit WAV is not supported")
    if channel is not None:
        if channel >= ch:
            raise SystemExit(f"{path}: has no channel {channel}")
        x = x.reshape(-1, ch)[:, channel]
    elif ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if sr != RATE:
        # Resample the whole loop as one period so it still closes
        x = signal.resample(x, int(round(len(x) * RATE / sr)))
    return x


def loop_points(bank: Path) -> dict[int, dict[float, Path]]:
    """rpm → load (0..1) → loop file, from the folder names (and the bank JSON's measured rpm where it gives one)"""
    measured: dict[str, float] = {}
    meta = bank / "EngineAudioBank.json"
    if meta.exists():
        def walk(node):
            if isinstance(node, dict):
                path = next((node[k] for k in ("path", "file", "asset", "wav") if isinstance(node.get(k), str)), None)
                rpm = next((node[k] for k in ("measuredRpm", "rpm", "targetRpm") if isinstance(node.get(k), (int, float))), None)
                if path and rpm and path.endswith(".wav"):
                    measured[path.replace("\\", "/")] = float(rpm)
                for v in node.values():
                    walk(v)
            elif isinstance(node, list):
                for v in node:
                    walk(v)

        walk(json.loads(meta.read_text()))
    points: dict[int, dict[float, Path]] = {}
    for wav in sorted(bank.glob("rpm_*/load_*.wav")):
        m_rpm = re.match(r"rpm_(\d+)", wav.parent.name)
        m_load = re.match(r"load_(\d+)", wav.stem)
        if not (m_rpm and m_load):
            continue
        rel = f"{wav.parent.name}/{wav.name}"
        rpm = int(round(measured.get(rel, float(m_rpm.group(1)))))
        load = int(m_load.group(1)) / (100.0 if len(m_load.group(1)) <= 3 else 1000.0)
        points.setdefault(rpm, {})[load] = wav
    return points


def cabin_tf(rpm_norm: float, on: bool):
    """The cabin's transfer function (zero phase) at a point of the rev range, on load or not (see `cabin`)"""
    # Opened up on 8 Dec 2026: the old shell (a 1.5 kHz corner on the closed throttle, the upper modes at 0.4-0.8 over a
    # 0.35 floor) tilted the cockpit 39 dB down at 4 kHz against 125 Hz, which left the idle a hum 40 dB under the AMG
    # and M6 cockpits above 1 kHz. Now the tilt is 16-18 dB at 4 kHz with the closed throttle and a little more on load
    # (where the exhaust is brighter to start with): the floor higher, the low modes softer, the corner far higher
    formants = [
        (110.0 + 35.0 * rpm_norm, 1.8, 1.8 if on else 1.4),
        (235.0 + 70.0 * rpm_norm, 2.3, 1.4 if on else 1.1),
        (520.0 + 200.0 * rpm_norm, 2.4, 0.9 if on else 0.8),
        (1150.0 + 320.0 * rpm_norm, 2.4, 0.8 if on else 0.7),
    ]
    floor = 0.45 if on else 0.55
    lp = (4200.0 + 3000.0 * rpm_norm) if on else (5200.0 + 2800.0 * rpm_norm)
    slope = 2.0 if on else 1.6

    def tf(f: np.ndarray) -> np.ndarray:
        hp = (f / 30.0) ** 2 / (1.0 + (f / 30.0) ** 2)
        return F1.resonant_formants(f, formants, base=floor) * hp / (1.0 + (f / lp) ** slope)

    return tf


def cabin(x: np.ndarray, rpm_norm: float, on: bool) -> np.ndarray:
    """A loop as heard in the cockpit, filtered circularly so it still closes on itself"""
    return F1.circular_filter(x, cabin_tf(rpm_norm, on))


def read_take(path: Path, channel: int | None = None) -> tuple[np.ndarray, list[dict[str, float]]]:
    """A DriveRecorder take and its `.rpm.csv` trace (t, csv_rpm, sim_rpm, csv_kmh, dyno torque, gear, throttle)"""
    x = read_wav(path, channel)
    trace = path.with_suffix(".rpm.csv")
    lines = trace.read_text().strip().splitlines()
    cols = lines[0].split(",")
    rows = []
    for line in lines[1:]:
        v = line.split(",")
        rows.append({c: float(v[i]) if i < len(v) and v[i] else 0.0 for i, c in enumerate(cols)})
    return x, rows


def take_crank(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A DriveRecorder --sweep or --free-idle take, the crank's forward angle (degrees, rising) after each step and
    the take's length in samples then: where in the recording the crank was at each angle"""
    x, rows = read_take(path)
    if not rows or "crank_deg" not in rows[0]:
        raise SystemExit(f"{path}: its .rpm.csv has no crank_deg/audio_n (record it with DriveRecorder --sweep or --free-idle)")
    ang = np.array([r["crank_deg"] for r in rows])
    n = np.array([r["audio_n"] for r in rows])
    # The cycle angle wraps every 720 degrees and the crank turns the negative way
    fwd = np.unwrap(ang, period=720.0)
    fwd = fwd[0] - fwd if fwd[-1] < fwd[0] else fwd - fwd[0]
    return x, fwd, n


def cycle_starts(fwd: np.ndarray, n: np.ndarray, offset=lambda rpm: 0.0 * rpm) -> np.ndarray:
    """Where each engine cycle starts (samples, fractional): every 720 degrees of the crank, moved on by `offset(rpm)`
    degrees at the cycle's revs (a smooth function, so a cycle's length changes by a hair at most)"""
    ks = np.arange(np.ceil(fwd[0] / 720.0) + 1, np.floor(fwd[-1] / 720.0) - 1) * 720.0
    g = np.interp(ks, fwd, n)
    rpm = 120.0 * RATE / np.maximum(1.0, np.gradient(g))
    return np.interp(ks + offset(rpm), fwd, n)


def cycle_shapes(x: np.ndarray, g: np.ndarray, points: int = 256) -> np.ndarray:
    """Each cycle read at `points` even points of the crank's turn"""
    idx = np.arange(len(x))
    return np.array([np.interp(np.linspace(g[k], g[k + 1], points, endpoint=False), idx, x) for k in range(len(g) - 1)])


def cycle_rpm(g: np.ndarray) -> np.ndarray:
    return 120.0 * RATE / np.maximum(1.0, np.diff(g))


def align_offset(ref_shapes: np.ndarray, ref_rpm: np.ndarray, shapes: np.ndarray, rpm: np.ndarray, centers: np.ndarray, half: float = 110.0):
    """How far (crank degrees, by rpm) a take's cycles must start later to line up with the reference's.

    Cut at the same crank angle, the overrun is out of step with the on-load sweep: its exhaust pulses reach the
    microphone at another point of the turn (85-145 degrees of the crank earlier here), so a blend of the two half
    cancels the firing order. Around each of `centers` (+-`half` rpm) the two takes' averaged cycles are compared at
    every lag, folded onto 180 degrees (a bank fires every 180, so a lag of 180 or 360 is near enough the same). From
    the clearest stretch outwards, each stretch takes the near-best lag closest to its neighbour's, and the lags,
    smoothed over five stretches, are read between the centres: the offset follows the revs without jumping a whole
    pulse. A take of one rpm (the idle) gets one lag."""
    points = ref_shapes.shape[1]
    fold = 4
    q = points // fold
    found, folded = [], []
    for c0 in centers:
        a = ref_shapes[np.abs(ref_rpm - c0) < half]
        b = shapes[np.abs(rpm - c0) < half]
        if len(a) < 4 or len(b) < 4:
            continue
        a = a.mean(0) - a.mean()
        b = b.mean(0) - b.mean()
        # c[k]: the reference k points on matches this take's cycle start
        c = np.fft.irfft(np.fft.rfft(a) * np.conj(np.fft.rfft(b)), points) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12)
        found.append(float(c0))
        folded.append(c.reshape(fold, q).mean(0))
    if not found:
        return lambda r: 0.0 * r
    folded = np.array(folded)
    start = int(np.argmax(folded.max(1)))
    lag = np.zeros(len(found))
    lag[start] = float(np.argmax(folded[start]))
    for order in (range(start + 1, len(found)), range(start - 1, -1, -1)):
        prev = lag[start]
        for i in order:
            c = folded[i]
            peaks = [k for k in range(q) if c[k] >= c[k - 1] and c[k] >= c[(k + 1) % q] and c[k] >= 0.8 * c.max()]
            prev = min((k + q * np.round((prev - k) / q) for k in peaks), key=lambda v: abs(v - prev))
            lag[i] = prev
    deg = -np.convolve(np.pad(lag, 2, mode="edge"), np.ones(5) / 5, mode="valid") * 720.0 / points
    if len(found) == 1:
        return lambda r: 0.0 * r + float(deg[0])
    return lambda r: np.interp(r, np.array(found), deg)


def level_sweep(x: np.ndarray, g: np.ndarray, rms_ramp: tuple[float, float], lo_rpm: float, hi_rpm: float) -> np.ndarray:
    """A sweep levelled as the loops are (`level_loop`): its RMS over each stretch of cycles on the ramp at their revs"""
    sos = signal.butter(2, 12.0, "highpass", fs=RATE, output="sos")
    y = signal.sosfiltfilt(sos, x)
    r = cycle_rpm(g)
    e = np.array([np.sqrt(np.mean(y[int(g[k]):int(g[k + 1])] ** 2)) + 1e-9 for k in range(len(g) - 1)])
    # A running mean of 15 cycles in dB: the level follows the revs, the cycle-to-cycle burn stays
    db = np.convolve(np.pad(20 * np.log10(e), 7, mode="edge"), np.ones(15) / 15, mode="valid")
    target = rms_ramp[0] + (rms_ramp[1] - rms_ramp[0]) * np.clip((r - lo_rpm) / max(1.0, hi_rpm - lo_rpm), 0.0, 1.0)
    gain = target / 10 ** (db / 20)
    mid = 0.5 * (g[:-1] + g[1:])
    y = y * np.interp(np.arange(len(y)), mid, gain)
    knee, ceil = 0.72, 0.92
    above = np.maximum(0.0, np.abs(y) - knee)
    return np.sign(y) * np.minimum(np.abs(y), knee + (ceil - knee) * np.tanh(above / (ceil - knee)))


def cabin_sweep(x: np.ndarray, g: np.ndarray, on: bool, lo_rpm: float, hi_rpm: float) -> np.ndarray:
    """A sweep as heard in the cockpit: `cabin`'s transfer function at each moment's revs, applied frame by frame (zero
    phase, so the cycle starts still hold)"""
    N, H = 4096, 2048
    win = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N) / N)  # periodic Hann: at half-frame hops the frames sum to 1
    freqs = np.fft.rfftfreq(2 * N, 1.0 / RATE)
    mid = 0.5 * (g[:-1] + g[1:])
    r = cycle_rpm(g)
    pad = np.concatenate([np.zeros(N), x, np.zeros(2 * N)])
    out = np.zeros(len(pad) + N)
    for start in range(0, len(x) + N, H):
        # The frame holds the take's samples start - N .. start
        frame = pad[start:start + N] * win
        rpm = float(np.interp(start - N / 2, mid, r))
        tf = cabin_tf(float(np.clip((rpm - lo_rpm) / max(1.0, hi_rpm - lo_rpm), 0.0, 1.0)), on)(freqs)
        # Zero-padded to twice its length and centred, so the two-sided response does not wrap
        y = np.fft.irfft(np.fft.rfft(np.concatenate([np.zeros(N // 2), frame, np.zeros(N // 2)])) * tf, 2 * N)
        out[start:start + 2 * N] += y
    return out[N + N // 2:N + N // 2 + len(x)]


def granular_tracks(on_take: Path, off_take: Path, idle_take: Path, lo_rpm: float, hi_rpm: float, skip_s: float = 1.0):
    """The engine as rev sweeps for `granular-engine.ts`: (microphone, layer) -> (samples, cycle starts).

    The on-load sweep is the reference; the overrun sweep's and the free idle's cycles are moved to line up with it
    (`align_offset`), so the player's blend of the two adds up. The overrun track is the overrun sweep and then the
    idle take after its first `skip_s` (the engine still settling), joined at a cycle start: below the sweep's revs,
    or at the physics' idle, the player reads the free-running idle. Each piece is levelled on the loops' ramps, and
    the cockpit's tracks go through `cabin_sweep` first."""
    on, on_fwd, on_n = take_crank(on_take)
    off, off_fwd, off_n = take_crank(off_take)
    idle, idle_fwd, idle_n = take_crank(idle_take)
    keep = idle_n >= skip_s * RATE
    idle_fwd, idle_n = idle_fwd[keep], idle_n[keep]
    g_on = cycle_starts(on_fwd, on_n)
    on_shapes, on_rpm = cycle_shapes(on, g_on), cycle_rpm(g_on)
    g = cycle_starts(off_fwd, off_n)
    off_shift = align_offset(on_shapes, on_rpm, cycle_shapes(off, g), cycle_rpm(g), np.arange(1975.0, 8126.0, 75.0))
    g_off = cycle_starts(off_fwd, off_n, off_shift)
    g = cycle_starts(idle_fwd, idle_n)
    r = cycle_rpm(g)
    idle_shift = align_offset(on_shapes, on_rpm, cycle_shapes(idle, g), r, np.array([float(np.median(r))]), half=60.0)
    g_idle = cycle_starts(idle_fwd, idle_n, idle_shift)
    print(
        f"  sweeps: {len(g_on) - 1} on-load cycles, {len(g_off) - 1} overrun moved {float(off_shift(np.array([3000.0]))[0]):.0f}"
        f"..{float(off_shift(np.array([7000.0]))[0]):.0f} degrees (3000..7000 rpm), {len(g_idle) - 1} idle moved {float(idle_shift(np.array([2050.0]))[0]):.0f}"
    )

    def piece(x: np.ndarray, gr: np.ndarray, on_load: bool, cockpit: bool, lead: int = 0) -> tuple[np.ndarray, np.ndarray]:
        y = cabin_sweep(x, gr, on_load, lo_rpm, hi_rpm) if cockpit else x
        y = level_sweep(y, gr, ON_RMS if on_load else OFF_RMS, lo_rpm, hi_rpm)
        a, b = max(0, int(np.floor(gr[0])) - lead), int(np.ceil(gr[-1])) + 1
        return y[a:b], gr - a

    # The join: the overrun's last 3 ms crossfade into the idle take's 3 ms before its first cycle (the slowest overrun
    # cycles and the idle's are within the player's 3 % trigger, so it may play straight on across it)
    xf = int(0.003 * RATE)
    w = 0.5 - 0.5 * np.cos(np.pi * np.arange(xf) / xf)

    out: dict[tuple[str, str], tuple[np.ndarray, np.ndarray]] = {}
    for mic, cockpit in (("exhaust", False), ("cabin", True)):
        out[(mic, "on")] = piece(on, g_on, True, cockpit)
        a, ga = piece(off, g_off, False, cockpit)
        b, gb = piece(idle, g_idle, False, cockpit, lead=xf)
        # Joined at the overrun's last cycle end and the idle's first cycle start (each moved by under half a sample)
        cut_a, cut_b = int(round(ga[-1])), int(round(gb[0]))
        a = a[:cut_a].copy()
        a[-xf:] = a[-xf:] * (1.0 - w) + b[cut_b - xf:cut_b] * w
        b = b[cut_b:]
        out[(mic, "off")] = (np.concatenate([a, b]), np.concatenate([ga[:-1], [float(cut_a)], gb[1:] - cut_b + cut_a]))
    return out


def onto_length(y: np.ndarray, n: int) -> np.ndarray:
    """Another loop of the same row (the same whole number of cycles) onto this one's length, resampled as one period"""
    return y if len(y) == n else signal.resample(y, n)


def circular_smooth(x: np.ndarray, k: int) -> np.ndarray:
    """A moving average over `k` samples that wraps round the loop"""
    if k <= 1:
        return x
    c = np.cumsum(np.concatenate([x[-(k // 2):], x, x[: k - k // 2]]))
    return (c[k:] - c[:-k])[: len(x)] / k


def coast_air(x: np.ndarray, db: float, seed: int) -> np.ndarray:
    """Our own exhaust-flow noise over an overrun loop: the gas leaving each cylinder is turbulent, so every pulse
    carries a burst of broadband noise that no two cycles share. White noise coloured like the loop's own spectrum
    (smoothed over a third of an octave, tilted 3 dB per octave brighter, 80 Hz to 10 kHz), gated by the loop's pulses
    (its envelope above 120 Hz, smoothed over 0.6 ms, to the power 1.5), `db` under the loop's RMS. All circular, so
    the loop still closes"""
    rng = np.random.default_rng(seed)
    n = len(x)
    f = np.fft.rfftfreq(n, 1.0 / RATE)
    hp = F1.circular_filter(x, lambda fr: (fr / 120.0) ** 4 / (1.0 + (fr / 120.0) ** 4))
    env = circular_smooth(np.abs(signal.hilbert(hp)), int(0.0006 * RATE))
    gate = (env / (np.mean(env) + 1e-12)) ** 1.5
    mag = np.abs(np.fft.rfft(x))
    lf = np.log2(np.maximum(f, 1.0))
    order = np.argsort(lf)
    shape = np.empty_like(mag)
    # A third-octave running mean of the power, on the log-frequency axis
    p = np.cumsum(np.concatenate([[0.0], mag[order] ** 2]))
    lo = np.searchsorted(lf[order], lf[order] - 1 / 6)
    hi = np.searchsorted(lf[order], lf[order] + 1 / 6, side="right")
    shape[order] = np.sqrt((p[hi] - p[lo]) / np.maximum(1, hi - lo))
    shape *= np.sqrt(np.maximum(f, 1.0) / 1000.0) * ((f >= 80) & (f <= 10000))
    noise = np.fft.irfft(np.fft.rfft(rng.standard_normal(n)) * shape, n)
    air = noise * gate
    return x + air * (rms(x) * 10 ** (db / 20.0) / (rms(air) + 1e-12))


def coast_vary(x: np.ndarray, rpm: float, db: float, jitter: float, seed: int) -> np.ndarray:
    """No two overrun firings alike: each of the loop's firings (four a turn) at its own level, drawn with a spread of
    `db` (dB, one sigma), and its own timing, `jitter` (a fraction of the firing interval, one sigma), the values
    joined smoothly from one firing to the next. All circular, so the loop still closes"""
    rng = np.random.default_rng(seed)
    n = len(x)
    firings = max(1, int(round(n / RATE * rpm / 15.0)))
    at = np.arange(firings + 1) * (n / firings)
    def curve(v: np.ndarray) -> np.ndarray:
        v = np.concatenate([v, v[:1]])
        return circular_smooth(np.interp(np.arange(n), at, v), max(1, int(n / firings / 2)))
    gain = 10 ** (curve(rng.normal(0.0, db, firings)) / 20.0)
    shift = curve(rng.normal(0.0, jitter * n / firings, firings))
    y = np.interp((np.arange(n) - shift) % n, np.arange(n + 1), np.concatenate([x, x[:1]]))
    return y * gain


def coast_layers(x: np.ndarray, takes: list[np.ndarray], db: float) -> np.ndarray:
    """Several engines' worth of overrun in one loop: the row's own loop twice over (2N cycles), with other takes of
    the same closed throttle under it, each recorded a half cycle per loop off the row's revs (2N + 1 or 2N - 1
    cycles in the same time), `db` under it. The takes drift through each other once per loop, so the overrun is no
    longer one fixed waveform repeating; every take is whole cycles, so the doubled loop still closes"""
    base = np.concatenate([x, x])
    out = base.copy()
    for t in takes:
        t = onto_length(t, len(base))
        out += t * (rms(base) * 10 ** (db / 20.0) / (rms(t) + 1e-12))
    return out


def coast_mid(x: np.ndarray, mid: np.ndarray, db: float, hz: float) -> np.ndarray:
    """Some of the part-load loop under an overrun loop, through a low-pass at `hz` (12 dB per octave), `db` under the
    overrun loop's RMS: the throttles are never quite shut on the overrun, so some cylinders still burn a little"""
    m = F1.circular_filter(onto_length(mid, len(x)), lambda fr: 1.0 / (1.0 + (fr / hz) ** 2))
    return x + m * (rms(x) * 10 ** (db / 20.0) / (rms(m) + 1e-12))


def exhaust_irs(ir_dir: Path) -> list[tuple[np.ndarray, float, float]]:
    """The two banks' exhaust paths as the engine script has them: Engine Simulator's own race-silencer responses (MIT,
    its `sound-library/new/`), the near bank's 1500 mm pipe into minimal_muffling_01, the far bank's 1900 mm, 4.4 dB
    quieter, into minimal_muffling_02: (response, gain, pipe length m)"""
    out = []
    for name, gain, length in (("minimal_muffling_01.wav", 1.0, 1.5), ("minimal_muffling_02.wav", 10 ** (-4.4 / 20), 1.9)):
        ir = read_wav(ir_dir / name)
        out.append((ir / (np.max(np.abs(ir)) + 1e-12), gain, length))
    return out


def tailpipe(x: np.ndarray, length_m: float, c: float = 560.0, refl: float = -0.55, echoes: int = 10) -> np.ndarray:
    """A pressure pulse down a hot pipe of `length_m` with an open end: the pulse and its echoes every 2L/c (c of the
    hot gas), each inverted and weaker, so a bang rings at the pipe's quarter-wave note"""
    d = int(round(2 * length_m / c * RATE))
    y = x.copy()
    for k in range(1, echoes):
        if k * d >= len(x):
            break
        y[k * d:] += x[: len(x) - k * d] * refl ** k
    return y


def exhaust_bang(rng: np.random.Generator, m: int) -> np.ndarray:
    """One afterfire: unburnt mixture lighting in the hot pipe, a pressure pulse that rises in 0.2-0.6 ms and dies in
    1.5-6 ms, roughened by the burn's own turbulence"""
    t = np.arange(m) / RATE
    tau_r, tau_d = rng.uniform(0.0002, 0.0006), rng.uniform(0.0015, 0.006)
    env = (1 - np.exp(-t / tau_r)) * np.exp(-t / tau_d)
    return env * (1 + rng.uniform(0.2, 0.6) * rng.standard_normal(m))


def backfire_shots(irs: list[tuple[np.ndarray, float, float]], variants: int = 16, seed: int = 23) -> dict[str, list[np.ndarray]]:
    """Our own overrun backfires, one per lift (the manifest's `backfire`), per view: each a burst from one bang to a
    run of eight pops thinning out over 0.3-1.3 s, at random from either bank, through that bank's pipe and silencer
    (`exhaust_irs`), radiated as the outflow's rate of change, with a little low burble under the run. The cockpit's
    are the same bursts through the cabin. Peak-normalised; the caller sets their level"""
    rng = np.random.default_rng(seed)
    shots: dict[str, list[np.ndarray]] = {"backfire_ext": [], "backfire_int": []}
    for i in range(variants):
        # A quarter of them a single bang or two; the rest runs of three to eight
        count = int(rng.integers(1, 3)) if i % 4 == 0 else int(rng.integers(3, 9))
        span = rng.uniform(0.3, 1.3)
        n = int((span + 0.5) * RATE)
        exc = [np.zeros(n), np.zeros(n)]
        t, amp = rng.uniform(0.0, 0.04), 1.0
        for j in range(count):
            d = int(t * RATE)
            if d >= n - int(0.05 * RATE):
                break
            m = int(0.04 * RATE)
            bank = int(rng.random() < 0.4)
            exc[bank][d:d + m] += amp * 10 ** (rng.normal(0.0, 3.0) / 20.0) * exhaust_bang(rng, m)
            t += rng.uniform(0.02, 0.1) * (1 + 1.5 * j / max(1, count)) * (span / 0.8)
            amp *= rng.uniform(0.55, 0.92)
        flow = np.zeros(n)
        for (ir, gain, length), e in zip(irs, exc):
            flow += gain * signal.fftconvolve(tailpipe(e, length), ir)[:n]
        y = np.diff(flow, prepend=0.0)
        # The run's burble: low noise through the near bank's pipe, dying over the run
        tt = np.arange(n) / RATE
        burble = signal.fftconvolve(tailpipe(rng.standard_normal(n) * np.exp(-tt / (0.35 * span)), 1.5), irs[0][0])[:n]
        burble = F1.circular_filter(burble, lambda f: 1.0 / (1.0 + (f / 400.0) ** 2))
        y += burble * (0.08 * rms(y) / (rms(burble) + 1e-12))
        end = int(np.max(np.nonzero(np.abs(y) > 1e-3 * np.max(np.abs(y)))[0])) + int(0.02 * RATE)
        y = y[: min(n, end)]
        for view in ("ext", "int"):
            v = y if view == "ext" else cabin(np.concatenate([y, np.zeros(int(0.1 * RATE))]), 0.6, False)[: len(y)]
            v = F1.prepare_oneshot(v, 0.9, 0.001, 0.03)
            shots[f"backfire_{view}"].append(v)
    return shots


def peak_tf(f: np.ndarray, hz: float, db: float, q: float) -> np.ndarray:
    """A zero-phase peaking filter's gain (a resonance of `db` at `hz`, bandwidth hz / q)"""
    g = 10 ** (db / 20.0) - 1.0
    return 1.0 + g / (1.0 + ((f - hz) / (hz / q / 2.0)) ** 2)


def intake_tf(f: np.ndarray) -> np.ndarray:
    """The induction as the cockpit hears it: the airbox and the throttle bodies sit on the engine, ahead of the
    bulkhead the driver's back is against, so the roar comes through the firewall: its top gone over 1.6 kHz, the
    firewall panel's own mode at 300 Hz [design]"""
    hp = (f / 40.0) ** 2 / (1.0 + (f / 40.0) ** 2)
    return hp / np.sqrt(1.0 + (f / 1600.0) ** 4) * peak_tf(f, 300.0, 3.0, 1.2)


def block_tf(f: np.ndarray) -> np.ndarray:
    """The cylinders' pressure as the structure carries it to the seat: through the block, the mounts and the tub,
    only the low end survives (over 320 Hz falling at 24 dB an octave), with the body's own modes at 45 Hz (the tub
    rocking on its mounts) and 115 Hz (the floor and the roof panel) [design]"""
    hp = (f / 25.0) ** 2 / (1.0 + (f / 25.0) ** 2)
    return hp / (1.0 + (f / 320.0) ** 4) * peak_tf(f, 45.0, 6.0, 1.5) * peak_tf(f, 115.0, 4.0, 2.0)


# With `--cockpit`: the cockpit's own render. Its engine sources (`GeneratedBanks`-style folders and takes, all cut at
# the exhaust's windows) and their levels against the cabin's exhaust on full load at the same row (dB)
COCKPIT: dict = {}


def cockpit_add(y_int: np.ndarray, src: dict[str, np.ndarray], k: dict[str, float]) -> np.ndarray:
    """The cockpit loop: the exhaust through the cabin (`y_int`) with the intake through the firewall and the block's
    structure-borne low end under it, each at its weight `k`, filtered circularly so the loop still closes"""
    out = y_int.copy()
    for name, tf in (("intake", intake_tf), ("block", block_tf)):
        if name in src:
            out = out + k[name] * F1.circular_filter(src[name], tf)
    return out


def cockpit_weights(y_int: np.ndarray, src: dict[str, np.ndarray], layer: str = "on") -> dict[str, float]:
    """Each source's gain on a loop, so it sits its layer's `COCKPIT` dB against the cabin's exhaust. The overrun has
    levels of its own: Engine Simulator's intake source is the runners' pressure, which swings hardest with the
    throttle shut (the manifold's vacuum), but what reaches the driver is the airbox's mouth, upstream of a shut
    throttle, so on the overrun it is set far lower"""
    k = {}
    for name, tf in (("intake", intake_tf), ("block", block_tf)):
        if name in src:
            db = COCKPIT["db" if layer == "on" else "db_off"][name]
            k[name] = rms(y_int) * 10 ** (db / 20.0) / (rms(F1.circular_filter(src[name], tf)) + 1e-12)
    return k


def valvetrain(n: int, rpm: float, seed: int) -> np.ndarray:
    """The valvetrain, our own synthesis: sixteen valves seat in each engine cycle (every cylinder's intake and
    exhaust), each a short ring of its valve and seat at 2.4-6 kHz, the same valve alike from one cycle to the next
    and every seating a little different in level (1.5 dB) and time (0.15 ms). Locked to the loop's cycles (a whole
    number of them), so the loop still closes. Unit RMS"""
    rng = np.random.default_rng(seed)
    period = 120.0 / rpm * RATE
    cycles = max(1, int(round(n / period)))
    period = n / cycles
    ring_n = int(0.004 * RATE)
    t = np.arange(ring_n) / RATE
    valves = []
    for v in range(16):
        f1, f2 = rng.uniform(2400, 4200), rng.uniform(4200, 6000)
        tau = rng.uniform(0.0006, 0.0012)
        ring = (np.sin(2 * np.pi * f1 * t) + 0.6 * np.sin(2 * np.pi * f2 * t + rng.uniform(0, 2 * np.pi))) * np.exp(-t / tau)
        # Intake valves close about 60 degrees after bottom centre, exhausts about 20 after top: two families, a
        # cylinder every 90 degrees of the 720
        phase = ((v // 2) * 90.0 + (240.0 if v % 2 == 0 else 380.0) + rng.uniform(-3, 3)) / 720.0 % 1.0
        valves.append((ring, phase, rng.uniform(0.7, 1.0)))
    out = np.zeros(n + ring_n)
    for c in range(cycles):
        for ring, phase, g in valves:
            at = int(round((c + phase) * period + rng.normal(0.0, 0.00015 * RATE))) % n
            out[at:at + ring_n] += ring * g * 10 ** (rng.normal(0.0, 1.5) / 20.0)
    out[:ring_n] += out[n:n + ring_n]
    out = out[:n]
    return out / (rms(out) + 1e-12)


# With `--valvetrain`: its level per view against each loop (dB at the top of the range; 6 dB less at the bottom, the
# valves seating faster with the revs). With `--ridge-cut`: the full-load loops' 1.15 kHz ridge taken down (dB at 8000
# rpm, nothing at 5000 and under)
VALVES: dict[str, float] = {}
RIDGE: dict[str, float] = {}


def dog_engagement(view: str, rng: np.random.Generator) -> np.ndarray:
    """The dog rings going in and the drive taking up again (our own synthesis): the dog faces meeting (a metal knock,
    1.6-6 kHz, a few ms), the case and the shafts taking the torque (a clunk, 250-600 Hz, about 25 ms), and the car's
    body rocking on the step in torque (the chassis at 30-55 Hz, the cabin's boom at 90-140 Hz, 60-90 ms). The cockpit,
    bolted to the same tub as the transaxle, hears mostly the body and the clunk; outside, mostly the knock"""
    n = int(0.3 * RATE)
    t = np.arange(n) / RATE
    metal = np.zeros(n)
    for f, tau in ((1650.0, 0.008), (2870.0, 0.006), (4120.0, 0.005), (5900.0, 0.004)):
        metal += rng.uniform(0.6, 1.0) * np.sin(2 * np.pi * f * rng.uniform(0.96, 1.04) * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / tau)
    click = rng.standard_normal(n) * np.exp(-t / 0.001)
    clunk = np.zeros(n)
    for f in (rng.uniform(250, 320), rng.uniform(380, 460), rng.uniform(520, 600)):
        clunk += rng.uniform(0.5, 1.0) * np.sin(2 * np.pi * f * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / rng.uniform(0.018, 0.03))
    body = np.sin(2 * np.pi * rng.uniform(30, 55) * t) * np.exp(-t / 0.09) + 0.7 * np.sin(2 * np.pi * rng.uniform(90, 140) * t) * np.exp(-t / 0.06)
    onset = 1 - np.exp(-t / 0.0015)
    if view == "int":
        y = 1.0 * body + 0.5 * clunk / (np.max(np.abs(clunk)) + 1e-9) + 0.25 * metal / (np.max(np.abs(metal)) + 1e-9) + 0.15 * click
    else:
        y = 0.25 * body + 0.35 * clunk / (np.max(np.abs(clunk)) + 1e-9) + 0.4 * metal / (np.max(np.abs(metal)) + 1e-9) + 0.15 * click
    y *= onset
    return y / (np.max(np.abs(y)) + 1e-9)


# With `--thud`: the dog engagement's peak per view against the full-load loops' RMS at the top (`thud_shot`)
THUD: dict[str, float] = {}


def thud_shot(view: str, rng: np.random.Generator, on_rms: float) -> np.ndarray:
    """The gear's sound under a shift: the dog engagement at `THUD`'s level when set, else the round-3 clack"""
    if THUD:
        return dog_engagement(view, rng) * on_rms * 10 ** (THUD[view] / 20.0)
    return gear_clack(view, rng) * (0.35 if view == "int" else 0.12) * on_rms * 4


def gear_clack(view: str, rng: np.random.Generator) -> np.ndarray:
    """The sequential box's dog rings going in: a short metal knock over a driveline thud (our own synthesis). The
    cockpit sits ahead of the transaxle and hears the thud; outside, the knock is faint under the exhaust"""
    n = int(0.12 * RATE)
    t = np.arange(n) / RATE
    metal = np.zeros(n)
    for f, tau in ((1650.0, 0.012), (2870.0, 0.009), (4120.0, 0.007), (5900.0, 0.005)):
        metal += rng.uniform(0.6, 1.0) * np.sin(2 * np.pi * f * rng.uniform(0.96, 1.04) * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / tau)
    thud = np.sin(2 * np.pi * rng.uniform(88.0, 104.0) * t) * np.exp(-t / 0.025) * (1 - np.exp(-t / 0.002))
    click = rng.standard_normal(n) * np.exp(-t / 0.0015)
    if view == "int":
        y = 1.0 * thud + 0.45 * metal + 0.25 * click
    else:
        y = 0.3 * thud + 0.3 * metal + 0.1 * click
    return y / (np.max(np.abs(y)) + 1e-9)


def idle_loop(take: Path, rpm: float, seconds: float = 10.0, xfade_s: float = 0.25, skip_s: float = 1.0,
              cut: dict | None = None, channel: int | None = None) -> np.ndarray:
    """The idle as one long loop from a free-running take (DriveRecorder --free-idle: nothing holds the crank, so it
    hunts about its idle and no two cycles burn alike), stretched from the take's mean revs onto `rpm`. Its end is put
    where the recording best matches its start, and the last `xfade_s` crossfades into the start, so the loop closes
    in phase without a click; at `seconds` long the wander does not repeat at a rate the ear can follow"""
    x, rows = read_take(take, channel)
    mean = float(np.mean([r["sim_rpm"] for r in rows if r["sim_rpm"] > 0]))
    x = signal.resample(x, int(round(len(x) * mean / rpm)))
    s, n, xf = int(skip_s * RATE), int(seconds * RATE), int(xfade_s * RATE)
    if s + n + int(0.06 * RATE) + xf > len(x):
        raise SystemExit(f"{take}: {len(x) / RATE:.1f} s is too short for a {seconds} s idle loop")
    head = x[s:s + xf]
    ends = np.arange(s + n - int(0.06 * RATE), s + n + int(0.06 * RATE))
    if cut is not None and "end" in cut:
        # Another source's take of the same run (Engine Simulator is deterministic): cut where the first one was
        end = int(cut["end"])
    else:
        score = [float(np.dot(x[e:e + xf], head)) / (float(np.linalg.norm(x[e:e + xf])) + 1e-12) for e in ends]
        end = int(ends[int(np.argmax(score))])
        if cut is not None:
            cut["end"] = end
    loop = x[s:end].copy()
    w = np.linspace(0.0, 1.0, xf)
    loop[:xf] = head * w + x[end:end + xf] * (1.0 - w)
    print(f"  idle take {take.name}: mean {mean:.0f} rpm onto {rpm:.0f}, loop {len(loop) / RATE:.2f} s")
    return loop


def downshift_shots(on_rms: float, pops: list[np.ndarray], variants: int = 6, seed: int = 11) -> dict[str, list[np.ndarray]]:
    """The down-shift's one-shots per view, with no engine in them: the loops play the blip at the physics' revs (the
    manifest's `shift.blip` lifts them onto the on-load layer), so an engine recording here would sound the blip twice,
    at its own pitch over theirs. What is left is the gearbox and the exhaust: the dog rings going in as the clutch
    comes home (the physics' 122-168 ms after the paddle), and on some, the exhaust crackling on the blip's trailing
    edge, one to three pops 30-90 ms apart"""
    rng = np.random.default_rng(seed)
    shots: dict[str, list[np.ndarray]] = {"gear_down_ext": [], "gear_down_int": []}
    for i in range(variants):
        engage = rng.uniform(0.115, 0.16)
        crackle: list[tuple[float, float, int]] = []
        if pops and i % 2 == 1:
            t = rng.uniform(0.13, 0.22)
            for _ in range(int(rng.integers(1, 4))):
                crackle.append((t, rng.uniform(0.45, 1.0), int(rng.integers(len(pops)))))
                t += rng.uniform(0.03, 0.09)
        clack_seed = int(rng.integers(1 << 30))
        for view in ("ext", "int"):
            y = np.zeros(int(0.5 * RATE))
            clack = thud_shot(view, np.random.default_rng(clack_seed), on_rms)
            d = int(engage * RATE)
            y[d:d + len(clack)] += clack[: len(y) - d]
            for at_s, g, k in crackle:
                pop = pops[k] * on_rms * (1.6 if view == "ext" else 1.0) * g
                d = int(at_s * RATE)
                m = min(len(pop), len(y) - d)
                y[d:d + m] += pop[:m]
            end = int(np.max(np.nonzero(np.abs(y) > 1e-4)[0])) + int(0.02 * RATE)
            y = y[: min(len(y), end)]
            fade = int(0.01 * RATE)
            y[-fade:] *= np.linspace(1, 0, fade)
            shots[f"gear_down_{view}"].append(y)
    return shots


def drive_shots(take: Path, cut_s: float, on_rms: float, lo_rpm: float, hi_rpm: float, seed: int = 7,
                cockpit_takes: dict[str, Path] | None = None):
    """Up-shift one-shots per view from an Engine Simulator drive held on the physics' revs (DriveRecorder --hold): the
    re-fire after the ignition cut as Engine Simulator plays it. Each starts at the gear change, as the player fires
    it, without the steady engine sound before the event (the loops play that); the take's level is scaled so its
    sound before each up-shift sits at the bank's full-load level, so the cracks keep their own loudness against the
    loops. A dog-ring clack goes under each"""
    x, rows = read_take(take)
    offset = len(x) / RATE - rows[-1]["t"]
    rng = np.random.default_rng(seed)
    events = []
    for a, b in zip(rows, rows[1:]):
        if a["gear"] != b["gear"] and a["gear"] >= 1 and b["gear"] >= 1:
            events.append((b["t"], b["gear"] > a["gear"], a["csv_rpm"], int(a["gear"])))
    at = lambda t: int(round((t + offset) * RATE))
    # One scale for the whole take: its sound just before each up-shift (full load near the limiter) onto the bank's
    pre = [rms(x[at(t - 0.12):at(t - 0.01)]) for t, up, _, _ in events if up]
    k = on_rms / float(np.median(pre))
    # The cockpit loops are levelled after the cabin's filter, so the cockpit shots take out its gain the same way:
    # measured on the take's full-load sound before the first up-shift
    t0 = next(t for t, up, _, _ in events if up)
    ref = x[at(t0 - 0.25):at(t0 - 0.01)]
    cabin_gain = rms(cabin(ref, float(np.clip((7800 - lo_rpm) / max(1.0, hi_rpm - lo_rpm), 0, 1)), True)) / rms(ref)
    # The cockpit's own sources from the same run (sample for sample), weighted on the same stretch as the loops are
    srcs: dict[str, np.ndarray] = {}
    src_k: dict[str, float] = {}
    if cockpit_takes:
        ref_int = cabin(ref, float(np.clip((7800 - lo_rpm) / max(1.0, hi_rpm - lo_rpm), 0, 1)), True)
        for name, path in cockpit_takes.items():
            srcs[name] = read_wav(path)
            if len(srcs[name]) != len(x):
                raise SystemExit(f"--cockpit-takes: {path.name} is not the same run as {take.name}")
        src_k = cockpit_weights(ref_int, {n: v[at(t0 - 0.25):at(t0 - 0.01)] for n, v in srcs.items()})
    shots: dict[str, list[np.ndarray]] = {"gear_up_ext": [], "gear_up_int": []}
    seen: set[int] = set()
    for t, up, rpm, gear in events:
        # Up-shifts only (`downshift_shots` makes the down-shifts' sounds), one of each gear change (the drive repeats
        # the first ones)
        if not up or gear in seen:
            continue
        seen.add(gear)
        seg = x[at(t):at(t) + int(0.26 * RATE)] * k
        tt = np.arange(len(seg)) / RATE
        # Silent through the cut (the loops' overrun layer plays it), in 4 ms as the cylinders fire again, held through
        # the two re-fire cracks, then gone in ~40 ms
        start = cut_s - 0.012
        env = np.clip((tt - start) / 0.004, 0, 1) * np.where(tt < cut_s + 0.06, 1.0, np.exp(-(tt - cut_s - 0.06) / 0.04))
        bark = seg * env
        rpm_norm = (rpm - lo_rpm) / max(1.0, hi_rpm - lo_rpm)
        for view in ("ext", "int"):
            y = bark.copy()
            if view == "int":
                pad = np.concatenate([y, np.zeros(int(0.1 * RATE))])
                y = cabin(pad, float(np.clip(rpm_norm, 0, 1)), True)[: len(y)] / cabin_gain
                for name, tf in (("intake", intake_tf), ("block", block_tf)):
                    if name in srcs:
                        sp = np.concatenate([srcs[name][at(t):at(t) + len(bark)] * env, np.zeros(int(0.1 * RATE))])
                        y = y + src_k[name] * F1.circular_filter(sp, tf)[: len(y)] * k / cabin_gain
            clack = thud_shot(view, rng, on_rms)
            # The dogs take the drive as the cut ends (the round-3 clack sat at the paddle)
            lead = np.zeros(int(cut_s * RATE)) if THUD else np.zeros(0)
            clack = np.concatenate([lead, clack])
            m = max(len(y), len(clack))
            y = np.pad(y, (0, m - len(y))) + np.pad(clack, (0, m - len(clack)))
            fade = int(0.01 * RATE)
            y[-fade:] *= np.linspace(1, 0, fade)
            shots[f"gear_up_{view}"].append(y)
    return shots


# --stereo-int: the cockpit's engine loops in two channels, from engine_sim_dry_mix.py --stereo (the near bank's exhaust
# to the left, the far bank's to the right above 250 Hz, the low end in the middle)
STEREO: dict = {}


def encode_ogg_stereo(ffmpeg: str, x: np.ndarray, out_path: Path) -> None:
    """F1.encode_ogg for an (n, 2) loop"""
    pcm = (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tmp = tf.name
    try:
        with wave.open(tmp, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", tmp, "-c:a", "libvorbis", "-q:a",
                        str(F1.OGG_QUALITY), str(out_path)], check=True)
    finally:
        os.unlink(tmp)


def stereo_cockpit(chans: list[np.ndarray], rpm_norm: float, on: bool, mono: np.ndarray, air: tuple[float, int] | None) -> np.ndarray:
    """The cockpit loop in two channels: each through the cabin, with the layer's own flow noise drawn apart per
    channel, at the mono cockpit loop's level (`mono`, already levelled) and rotated to start on a quiet sample as it
    does"""
    ys = []
    for c, v in enumerate(chans):
        if air is not None:
            v = coast_air(v, air[0], air[1] + 7919 * c)
        ys.append(cabin(v, rpm_norm, on))
    y = np.stack(ys, axis=1)
    y -= y.mean(axis=0)
    y *= rms(mono) / max(1e-12, float(np.sqrt(np.mean(y ** 2))))
    pk = float(np.max(np.abs(y)))
    if pk > 0.98:
        y *= 0.98 / pk
    m = y.mean(axis=1)
    score = np.abs(m) + 2.0 * np.abs(m - np.roll(m, 1)) + 2.0 * np.abs(np.roll(m, -1) - m)
    return np.roll(y, -int(np.argmin(score)), axis=0).astype(np.float32)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("bank", type=Path)
    ap.add_argument("--out", type=Path, default=LC.DEFAULT_OUT_DIR)
    ap.add_argument("--ffmpeg", default=os.environ.get("FFMPEG", "ffmpeg"))
    ap.add_argument("--limiter-rpm", type=int, default=8000)
    ap.add_argument("--preview", type=Path, help="Also write rev-sweep MP3s (ext, int) here")
    ap.add_argument("--drive", type=Path, help="DriveRecorder --hold take (its .rpm.csv beside it) for the gear one-shots")
    ap.add_argument("--cut-s", type=float, default=SHIFT["cutS"], help="The take's ignition cut (s)")
    ap.add_argument("--loop-seconds", type=float, default=2.6, help="The loops' length, for the manifest")
    ap.add_argument("--idle-take", type=Path, help="DriveRecorder --free-idle take (its .rpm.csv beside it) for the idle row")
    ap.add_argument("--idle-rpm", type=float, default=2047.0, help="The physics' idle: the row the idle take plays at")
    ap.add_argument("--granular", type=Path, nargs=2, metavar=("ON", "OFF"),
                    help="DriveRecorder --sweep takes (on load, overrun): the engine as rev sweeps (needs --idle-take with crank angles)")
    ap.add_argument("--coast", type=Path, help="Tried in round 4, not used (docs/cars/lc-gt3.md). A bank of overrun rows (one column each) for the off layer, in place of the closed-throttle column")
    ap.add_argument("--coast-air", type=float, metavar="DB", help="Pulse-gated exhaust-flow noise on the off loops, DB re their RMS (the bank uses -6)")
    ap.add_argument("--stereo-int", type=Path, nargs=2, metavar=("BANK", "IDLE_TAKE"),
                    help="The cockpit's engine loops in stereo, from engine_sim_dry_mix.py --stereo outputs of the same takes (its bank folder and idle take)")
    ap.add_argument("--load-air", type=float, metavar="DB",
                    help="The --coast-air exhaust-flow noise on the full-load loops too, DB re their RMS")
    ap.add_argument("--coast-mid", type=float, nargs=2, metavar=("DB", "HZ"),
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). The part-load column under the off loops, DB re their RMS, low-passed at HZ (e.g. -6 1200)")
    ap.add_argument("--transaxle", action="store_true",
                    help="The transaxle as layers of its own (synth_lc_gt3_bank.add_transaxle: each pair's mesh, the final drive at five speeds)")
    ap.add_argument("--mesh-speed", type=float, metavar="DB",
                    help="With --transaxle: each pair's mesh follows its input shaft's speed, DB per doubling up to 6000 rpm, and turns with the driveshafts while the clutch slips")
    ap.add_argument("--cockpit-transaxle", action="store_true",
                    help="With --transaxle: the cockpit's own gear pairs (synth_lc_gt3_bank.add_cockpit_transaxle, gearMeshInt); the outside's are unchanged")
    ap.add_argument("--thud", type=float, nargs=2, metavar=("EXT", "INT"),
                    help="The dog engagement under every shift, its peak per view over the full-load loops' RMS at the top (dB)")
    ap.add_argument("--cockpit", type=Path, nargs=2, metavar=("INTAKE", "BLOCK"),
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). The cockpit's own render: banks of Engine Simulator's intake and block sources (ENGINE_AUDIO_SOURCE, runtime-patches/audio-source-taps.patch), cut at the exhaust's windows")
    ap.add_argument("--cockpit-takes", type=Path, nargs=4, metavar=("IDLE_INTAKE", "IDLE_BLOCK", "HOLD_INTAKE", "HOLD_BLOCK"),
                    help="The same sources' free-idle and hold takes (same runs as --idle-take and --drive)")
    ap.add_argument("--cockpit-db", type=float, nargs=2, default=(-6.0, -3.0), metavar=("INTAKE", "BLOCK"),
                    help="The sources' levels against the cabin's exhaust on full load (dB)")
    ap.add_argument("--cockpit-db-off", type=float, nargs=2, default=(-22.0, -10.0), metavar=("INTAKE", "BLOCK"),
                    help="The same on the overrun loops (dB)")
    ap.add_argument("--valvetrain", type=float, nargs=2, metavar=("EXT", "INT"),
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). Our own valvetrain under every engine loop, dB against the loop at 8000 rpm (6 dB less at the bottom)")
    ap.add_argument("--ridge-cut", type=float, metavar="DB", help="Tried in round 4, not used (docs/cars/lc-gt3.md). Take the full-load loops' 1.15 kHz ridge down by DB at 8000 rpm")
    ap.add_argument("--backfires", type=Path, metavar="IR_DIR",
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). Our own backfires through the exhaust's silencer responses (Engine Simulator's es/sound-library/new)")
    ap.add_argument("--backfire-count", type=int, default=16, help="Backfires per view")
    ap.add_argument("--backfire-db", type=float, nargs=2, default=(12.0, 9.0), metavar=("EXT", "INT"),
                    help="Their peak over the full-load loops' RMS at the top, per view (dB)")
    ap.add_argument("--coast-layers", nargs="+", metavar="BANK... DB",
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). Banks of closed-throttle rows rendered a half cycle per loop off each row's revs, layered under the doubled off loops, DB re them")
    ap.add_argument("--coast-vary", type=float, nargs=2, metavar=("DB", "JITTER"),
                    help="Tried in round 4, not used (docs/cars/lc-gt3.md). Each off-loop firing at its own level (DB, one sigma) and timing (JITTER of the interval, one sigma)")
    args = ap.parse_args()
    if args.thud:
        THUD.update(ext=args.thud[0], int=args.thud[1])
    if args.valvetrain:
        VALVES.update(ext=args.valvetrain[0], int=args.valvetrain[1])
    if args.ridge_cut:
        RIDGE["db"] = args.ridge_cut

    points = loop_points(args.bank)
    rows = sorted(r for r, loads in points.items() if loads)
    if len(rows) < 3:
        raise SystemExit(f"{args.bank}: found {len(rows)} rpm rows (rpm_####/load_###.wav); need at least 3")
    lo_rpm, hi_rpm = rows[0], rows[-1]
    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)
    manifest = {
        "source": "Engine Simulator (AngeTheGreat, MIT) via engine-sim-unity-audio (MIT): scripts/audio/engine-sim/lc_gt3_v8.mr, scripts/audio/import_engine_sim_bank.py",
        "sampleRate": RATE,
        "loopSeconds": args.loop_seconds,
        "engine": {"ext": [], "int": []},
        "turbo": [],
        "transmission": [],
        "oneshots": [],
        "throttleCurve": {
            "ext": [[0.0, 0.0], [0.1, 0.22], [0.25, 0.52], [0.5, 0.8], [0.75, 0.94], [1.0, 1.0]],
            "int": [[0.0, 0.0], [0.1, 0.25], [0.25, 0.55], [0.5, 0.82], [0.75, 0.95], [1.0, 1.0]],
        },
        # The closed throttle's corner sits at 4.5 kHz: the off loops are already 12-19 dB darker than the on loops
        # from engine-sim itself, and a 2.2 kHz corner on top left the idle a hum
        "loadFilter": {"coastHz": 4500, "loadHz": 16000, "tauS": 0.025},
        "viewTone": {
            "int": {"peakHz": 200, "peakDb": 3.0, "peakQ": 1.3, "shelfHz": 4000, "shelfDb": -2.5},
            "ext": {"peakHz": 760, "peakDb": 1.8, "peakQ": 1.1, "shelfHz": 5000, "shelfDb": 1.5},
        },
        "shift": SHIFT if args.drive else {"style": "sequential", "cutS": 0.07},
        "lift": {"popMinRpm": 5000, "crackleMinRpm": 6200, "downshiftPopChance": 0.4},
        "limiterRetriggerS": 0.8,
    }

    written = {"manifest.json"}
    loops: dict[str, np.ndarray] = {}
    # The idle row's overrun layer is the free-running take, in place of the dynamometer's held loop at that rpm
    idle_row = min(rows, key=lambda r: abs(r - args.idle_rpm)) if args.idle_take else None
    if idle_row is not None and abs(idle_row - args.idle_rpm) > 25:
        raise SystemExit(f"--idle-take: no row within 25 rpm of {args.idle_rpm:.0f} (render one with --rpms)")
    idle_cut: dict = {}
    idle = idle_loop(args.idle_take, idle_row, cut=idle_cut) if args.idle_take else None
    if args.cockpit:
        COCKPIT["banks"] = {"intake": loop_points(args.cockpit[0]), "block": loop_points(args.cockpit[1])}
        COCKPIT["db"] = {"intake": args.cockpit_db[0], "block": args.cockpit_db[1]}
        COCKPIT["db_off"] = {"intake": args.cockpit_db_off[0], "block": args.cockpit_db_off[1]}
        if idle is not None:
            if not args.cockpit_takes:
                raise SystemExit("--cockpit with --idle-take needs --cockpit-takes")
            COCKPIT["idle"] = {n: idle_loop(t, idle_row, cut=idle_cut) for n, t in zip(("intake", "block"), args.cockpit_takes[:2])}
    if args.stereo_int:
        STEREO["bank"] = args.stereo_int[0]
        STEREO["idle"] = [idle_loop(args.stereo_int[1], idle_row, cut=dict(idle_cut), channel=c) for c in (0, 1)] if idle is not None else None
    coast = loop_points(args.coast) if args.coast else {}
    for rpm in rows:
        loads = points[rpm]
        on_src = loads[max(loads)]
        off_src = loads[min(loads)]
        if args.coast:
            # The overrun row from the coast bank: its one column, at the engine-brake throttle
            near = min(coast, key=lambda r: abs(r - rpm))
            if abs(near - rpm) > 25:
                raise SystemExit(f"--coast: no row within 25 rpm of {rpm}")
            off_src = next(iter(coast[near].values()))
        rpm_norm = (rpm - lo_rpm) / max(1, hi_rpm - lo_rpm)
        for layer, src in (("on", on_src), ("off", off_src)):
            free = idle is not None and layer == "off" and rpm == idle_row
            x = idle if free else read_wav(src)
            csrc: dict[str, np.ndarray] = {}
            if COCKPIT:
                col = max(loads) if layer == "on" else min(loads)
                csrc = COCKPIT["idle"] if free else {n: read_wav(COCKPIT["banks"][n][rpm][col]) for n in ("intake", "block")}
                if any(len(v) != len(x) for v in csrc.values()):
                    raise SystemExit(f"--cockpit: the {rpm} rpm {layer} sources are not cut at the exhaust's window")
            if RIDGE and layer == "on":
                cut = RIDGE["db"] * float(np.clip((rpm - 5000.0) / 3000.0, 0.0, 1.0))
                if cut:
                    x = F1.circular_filter(x, lambda f: peak_tf(f, 1150.0, -cut, 1.2))
            air: tuple[float, int] | None = None
            if layer == "on" and args.load_air is not None:
                # The same exhaust-flow noise on full load, where far more gas flows (its own seeds)
                air = (args.load_air, 9500 + rpm)
                x = coast_air(x, *air)
            if layer == "off" and not free and args.coast_air is not None:
                air = (args.coast_air, 9100 + rpm)
            schans: list[np.ndarray] | None = None
            if STEREO:
                if free:
                    schans = STEREO["idle"]
                else:
                    rel = src.relative_to(src.parent.parent)
                    schans = [read_wav(STEREO["bank"] / rel, c) for c in (0, 1)]
                if any(len(v) != len(x) for v in schans):
                    raise SystemExit(f"--stereo-int: the {rpm} rpm {layer} loop is not the mono one's length")
            if layer == "off" and not free:
                if args.coast_mid:
                    db, hz = args.coast_mid
                    x = coast_mid(x, read_wav(loads[sorted(loads)[len(loads) // 2]]), db, hz)
                if args.coast_layers:
                    takes = []
                    for b in args.coast_layers[:-1]:
                        pts = loop_points(Path(b))
                        near = min(pts, key=lambda r: abs(r - rpm))
                        if abs(near - rpm) > 25:
                            raise SystemExit(f"--coast-layers {b}: no row within 25 rpm of {rpm}")
                        takes.append(read_wav(next(iter(pts[near].values()))))
                    x = coast_layers(x, takes, float(args.coast_layers[-1]))
                if args.coast_vary:
                    x = coast_vary(x, rpm, *args.coast_vary, 9300 + rpm)
                if args.coast_air is not None:
                    x = coast_air(x, args.coast_air, 9100 + rpm)
            lo, hi = ON_RMS if layer == "on" else OFF_RMS
            target = lo + (hi - lo) * rpm_norm
            for view in ("ext", "int"):
                y = x if view == "ext" else cabin(x, rpm_norm, layer == "on")
                if view == "int" and csrc:
                    y = cockpit_add(y, csrc, cockpit_weights(y, csrc, layer))
                if VALVES:
                    db = VALVES[view] - 6.0 * (1.0 - float(np.clip(rpm_norm, 0, 1)))
                    y = y + valvetrain(len(y), rpm, 7700 + rpm) * rms(y) * 10 ** (db / 20.0)
                y = F1.level_loop(y, target, peak_ceiling=0.92)
                fn = f"engine_{view}_{layer}_{rpm}.ogg"
                loops[fn] = y
                if view == "int" and schans is not None:
                    ys = stereo_cockpit(schans, rpm_norm, layer == "on", y, air)
                    encode_ogg_stereo(args.ffmpeg, ys, out / fn)
                    entry = {"file": fn, "layer": layer, "rpm": rpm, "channels": 2, "rms": round(float(np.sqrt(np.mean(ys.astype(np.float64) ** 2))), 4)}
                else:
                    F1.encode_ogg(args.ffmpeg, y, out / fn)
                    entry = {"file": fn, "layer": layer, "rpm": rpm, "channels": 1, "rms": round(rms(y), 4)}
                written.add(fn)
                manifest["engine"][view].append(entry)
                print(f"  {fn:<28} {len(y) / RATE:5.3f}s from {args.idle_take.name if free else src.relative_to(src.parent.parent.parent)}")
    for view in ("ext", "int"):
        manifest["engine"][view].sort(key=lambda e: (e["layer"], e["rpm"]))

    if args.transaxle:
        LC.add_transaxle(out, args.ffmpeg, manifest, written, args.mesh_speed)
        if args.cockpit_transaxle:
            LC.add_cockpit_transaxle(out, args.ffmpeg, manifest, written)
    else:
        LC.add_driveline(out, args.ffmpeg, manifest, written)

    top_rpm = min(rows, key=lambda r: abs(r - args.limiter_rpm))
    top = loops[f"engine_int_on_{top_rpm}.ogg"]
    shots = [s for s in F1.synth_oneshots({"engine_int_on_13000.ogg": top}) if s[0] not in ("blowoff", "limiter")]
    gains: dict[str, float] = {}
    if args.drive:
        # The gear sounds from the drive, one per view as the player's `throttleCut` shift plays them (its own
        # gear click, cut bark and blip are off), in place of the synthesised ones
        pops = [w for role, _, w in shots if role == "pop_ext"]
        top_on = ON_RMS[0] + (ON_RMS[1] - ON_RMS[0]) * (min(top_rpm, 7800) - lo_rpm) / max(1, hi_rpm - lo_rpm)
        ctakes = {"intake": args.cockpit_takes[2], "block": args.cockpit_takes[3]} if args.cockpit and args.cockpit_takes else None
        drive = drive_shots(args.drive, args.cut_s, top_on, lo_rpm, hi_rpm, cockpit_takes=ctakes)
        drive.update(downshift_shots(top_on, pops))
        shots = [s for s in shots if s[0] not in ("gear_up", "gear_down", "shift_cut")]
        for role, waves in drive.items():
            for i, w in enumerate(waves, 1):
                peak = float(np.max(np.abs(w)))
                # Kept at the loops' scale: the file is normalised and its manifest gain puts it back
                fn = f"oneshot_{role}_{i}.ogg"
                shots.append((role, fn, w / peak * 0.9))
                gains[fn] = round(peak / 0.9, 4)
    if args.backfires:
        # Our own backfires in place of the synthesised pops: one per lift through the manifest's `backfire` gate
        shots = [s for s in shots if s[0] not in ("backfire_ext", "backfire_int", "pop_ext")]
        top_on = ON_RMS[0] + (ON_RMS[1] - ON_RMS[0]) * (min(top_rpm, 7800) - lo_rpm) / max(1, hi_rpm - lo_rpm)
        for role, waves in backfire_shots(exhaust_irs(args.backfires), args.backfire_count).items():
            db = args.backfire_db[0 if role.endswith("ext") else 1]
            for i, w in enumerate(waves, 1):
                fn = f"oneshot_{role}_{i}.ogg"
                shots.append((role, fn, w))
                # Its peak `db` over the full-load loops' RMS at the top, before the gate's throttle curve
                gains[fn] = round(top_on * 10 ** (db / 20.0) / float(np.max(np.abs(w))), 4)
        manifest["backfire"] = BACKFIRE
    n = int(0.78 * RATE)
    t = np.arange(n) / RATE
    gate = 0.12 + 0.88 * np.power(0.5 + 0.5 * np.cos(2.0 * math.pi * 25.0 * t), 2.0)
    shots.append(("limiter", "oneshot_limiter.ogg", F1.prepare_oneshot(np.resize(top.astype(np.float64), n) * gate, 0.78, 0.006, 0.035)))
    for role, fn, wav in shots:
        F1.encode_ogg(args.ffmpeg, wav, out / fn)
        written.add(fn)
        entry = {"file": fn, "role": role, "channels": 1, "seconds": round(len(wav) / RATE, 3), "peak": round(float(np.max(np.abs(wav))), 3)}
        if fn in gains:
            entry["gain"] = gains[fn]
        manifest["oneshots"].append(entry)

    if args.granular:
        if not args.idle_take:
            raise SystemExit("--granular needs --idle-take (recorded with crank angles)")
        tracks = []
        for (mic, layer), (y, gr) in granular_tracks(*args.granular, args.idle_take, lo_rpm, hi_rpm).items():
            fn = f"sweep_{mic}_{layer}.ogg"
            F1.encode_ogg(args.ffmpeg, y, out / fn, quality=6)
            written.add(fn)
            tracks.append({"file": fn, "layer": layer, "source": mic, "samples": int(len(y)), "grains": [round(float(v), 3) for v in gr]})
            r = cycle_rpm(gr)
            print(f"  {fn:<28} {len(y) / RATE:5.2f}s, {len(gr) - 1} cycles, {r.min():.0f}-{r.max():.0f} rpm, rms {rms(y):.3f}")
        # The cockpit's sweeps went through the cabin, so each view hears one microphone; every head turns with the
        # crank, so a blend of the layers (a blip, a lift) is one engine
        manifest["granular"] = {
            "tracks": tracks,
            "mix": {"ext": {"exhaust": 1.0, "cabin": 0.0}, "int": {"exhaust": 0.0, "cabin": 1.0}},
            "lockstep": True,
        }

    for p in out.glob("*.ogg"):
        if p.name not in written:
            p.unlink()
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Built {len(written) - 1} Ogg files from {len(rows)} rpm rows ({lo_rpm}-{hi_rpm} rpm) -> {out}")

    if args.preview:
        args.preview.mkdir(parents=True, exist_ok=True)
        sweep = [r for r in rows if r <= args.limiter_rpm]
        for view in ("ext", "int"):
            inputs: list[str] = []
            for r in sweep:
                # Each point held ≈ 2 s (the loops can be under 1 s) before a short crossfade to the next
                inputs += ["-stream_loop", "2", "-i", str(out / f"engine_{view}_on_{r}.ogg")]
            chain, prev = [], "[0]"
            for i in range(1, len(sweep)):
                tag = f"[a{i}]" if i < len(sweep) - 1 else ""
                chain.append(f"{prev}[{i}]acrossfade=d=0.25{tag}")
                prev = tag
            subprocess.run(
                [args.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *inputs, "-filter_complex", ";".join(chain), "-b:a", "160k",
                 str(args.preview / f"lc-gt3-engine-preview-{view}.mp3")],
                check=True,
            )
        print(f"Previews -> {args.preview}")


if __name__ == "__main__":
    main()
