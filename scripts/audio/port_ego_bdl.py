#!/usr/bin/env python3
"""
Port a Codemasters EGO Engine `.bdl` (`bndl` / `egoe` v118–v119) powertrain sound bundle into a LibreCorsa sound bank.

An EGO `.bdl` bundle stores four `egoe` tracks, 48 kHz mono 16-bit rev sweeps, each with the sample position of every
engine cycle (two crank turns) in it:
  0: engine microphone, on-load sweep (up)
  1: engine microphone, overrun sweep (down)
  2: exhaust microphone, on-load sweep (up)
  3: exhaust microphone, overrun sweep (down)
The game plays both microphones together, cycle by cycle at the car's revs. The bank keeps that:

- `granular`: the four sweeps as they are, with their cycle positions, for the player's car
  (`src/lib/sim/granular-engine.ts` plays them on the audio thread as the game does), and each microphone's level per
  view (the cockpit hears the engine over the exhaust, the outside the other way round).
- `engine`: loops at fixed revs for the other cars and for browsers without an AudioWorklet, rendered by the same walk
  through the recorded cycles (`SweepWalk`, a copy of the player's) at each anchor and closed on a cycle boundary, both
  microphones mixed as in `granular`.

Every level keeps the recording's own: one gain per view brings the cockpit's and the outside's on-load mix to
ON_RMS, and the overrun stays as far under it as the modder recorded it. The rest of the bank (transmission, turbo,
one-shots, skid, traction control, the MGU-K) comes from another bank (`--aux-dir`, `--mgu-ogg`).

Usage:
  python3 scripts/audio/port_ego_bdl.py \
    "/path/to/ford_2026.bdl" public/cars/f12026-ford/audio \
    --aux-dir public/cars/f12026/audio \
    --mgu-ogg public/cars/lc25/audio/mgu.ogg \
    --source "Red Bull Ford Engine Sound Mod [F1 26] by gallagheri (https://www.overtake.gg/downloads/red-bull-ford-engine-sound-mod-f1-26.88478/) — all rights reserved, used with permission"
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

RATE = 48000
FFMPEG_DEFAULT = "/opt/homebrew/bin/ffmpeg"
DEFAULT_ANCHORS = [4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000]
LOOP_S = 2.4
# The on-load mix's level in each view (RMS over the sweep from 6000 to 12000 rpm), as the bank's other engines
ON_RMS = 0.19
# Each microphone's share of a view's mix before it is brought to ON_RMS
MIX = {
    "int": {"engine": 1.0, "exhaust": 0.85},
    "ext": {"engine": 0.6, "exhaust": 1.0},
}
# The walk through the recorded cycles (granular-engine.ts DEFAULT_GRANULAR_OPTIONS)
TRIGGER = 0.03
WINDOW = 0.012
COMPARE_POINTS = 48
TRACK_ROLES = [("engine", "on"), ("engine", "off"), ("exhaust", "on"), ("exhaust", "off")]


def _catmull_rom(y: np.ndarray, pos: np.ndarray) -> np.ndarray:
    """Evaluate 1D array `y` at fractional indices `pos` using C1 Catmull-Rom cubic interpolation."""
    n = len(y)
    i1 = np.floor(pos).astype(np.int64)
    t = pos - i1
    i0 = np.clip(i1 - 1, 0, n - 1)
    i1c = np.clip(i1, 0, n - 1)
    i2 = np.clip(i1 + 1, 0, n - 1)
    i3 = np.clip(i1 + 2, 0, n - 1)
    y0, y1, y2, y3 = y[i0], y[i1c], y[i2], y[i3]
    a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3
    a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3
    a2 = -0.5 * y0 + 0.5 * y2
    a3 = y1
    return ((a0 * t + a1) * t + a2) * t + a3


def rms(x: np.ndarray) -> float:
    if len(x) == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))


def encode_ogg(ffmpeg: str, x: np.ndarray, out_path: Path, quality: int = 4) -> int:
    """Encode a mono float array to Ogg Vorbis at RATE Hz using ffmpeg."""
    pcm = (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tmp_wav = tf.name
    try:
        with wave.open(tmp_wav, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", tmp_wav, "-c:a", "libvorbis", "-q:a", str(quality), str(out_path)],
            check=True,
        )
    finally:
        if os.path.exists(tmp_wav):
            os.remove(tmp_wav)
    return 1


def derive_limiter_from_high_rpm(high_on_x: np.ndarray, freq_hz: float = 12.5, dur_s: float = 0.88) -> np.ndarray:
    """Derive a rev-limiter fuel/ignition cut stutter one-shot from the car's highest-RPM on-load loop."""
    need = int(round(dur_s * RATE))
    mono = high_on_x
    if len(mono) < need:
        mono = np.tile(mono, math.ceil(need / len(mono)))
    start = max(0, (len(mono) - need) // 2)
    seg = mono[start : start + need].copy()
    t = np.arange(need, dtype=np.float32) / RATE
    pulse = 0.14 + 0.86 * np.power(0.5 + 0.5 * np.cos(2.0 * np.pi * freq_hz * t), 1.8)
    seg = seg * pulse
    fi = min(int(0.005 * RATE), len(seg) // 4)
    fo = min(int(0.025 * RATE), len(seg) // 3)
    if fi > 0:
        seg[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    if fo > 0:
        seg[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)
    pk = float(np.max(np.abs(seg)))
    if pk > 1e-5:
        seg = seg * (0.78 / pk)
    return seg.astype(np.float32)


# Smooth monotonic throttle response: brisk on-load pickup with clean overrun transition
THROTTLE_CURVE = {
    "ext": [[0.0, 0.0], [0.1, 0.22], [0.25, 0.52], [0.5, 0.80], [0.75, 0.93], [1.0, 1.0]],
    "int": [[0.0, 0.0], [0.1, 0.25], [0.25, 0.55], [0.5, 0.82], [0.75, 0.94], [1.0, 1.0]],
}


@dataclass
class EgoeTrack:
    index: int
    version: int
    sample_rate: int
    pcm: np.ndarray  # mono float32 [-1, 1]
    rpm_table: np.ndarray  # 1024 float32
    grains: np.ndarray  # float64 exact 720-degree cycle boundaries in samples


def parse_bdl(path: Path) -> list[EgoeTrack]:
    """Parse all `egoe` tracks from a Codemasters EGO `.bdl` (v118/v119) audio bundle."""
    data = path.read_bytes()
    if len(data) < 8 or data[:4] != b"bndl":
        raise SystemExit(f"{path}: expected 'bndl' header (>= 8 bytes), found {data[:4]!r} ({len(data)} bytes)")
    ver = struct.unpack_from("<I", data, 4)[0]
    if ver not in (118, 119):
        print(f"warning: unexpected bndl version {ver} (tested on 118/119)", file=sys.stderr)

    tracks: list[EgoeTrack] = []
    pos = 8
    for idx in range(4):
        off = data.find(b"egoe", pos)
        if off == -1:
            raise SystemExit(f"{path}: expected 4 'egoe' blocks, found {idx}")
        if off + 72 > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated header ({len(data) - off} < 72)")
        ever = struct.unpack_from("<I", data, off + 4)[0]
        sr = struct.unpack_from("<I", data, off + 52)[0]
        if sr == 0:
            raise SystemExit(f"{path} egoe[{idx}]: invalid sample rate 0")
        curves_bytes = struct.unpack_from("<I", data, off + 68)[0]
        pcm_len_off = off + 72 + curves_bytes
        if pcm_len_off + 4 > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated curves/PCM header ({pcm_len_off + 4} > {len(data)})")
        nsamp = struct.unpack_from("<I", data, pcm_len_off)[0]
        pcm_start = pcm_len_off + 4
        pcm_end = pcm_start + nsamp * 2
        if pcm_end > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated PCM ({pcm_end} > {len(data)})")
        pcm = np.frombuffer(data[pcm_start:pcm_end], "<i2").astype(np.float32) / 32768.0

        rpm_off = pcm_end
        if rpm_off + 4 > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated RPM table header ({rpm_off + 4} > {len(data)})")
        n_rpm = struct.unpack_from("<I", data, rpm_off)[0]
        rpm_start = rpm_off + 4
        rpm_end = rpm_start + n_rpm * 4
        if rpm_end > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated RPM table ({rpm_end} > {len(data)})")
        rpm_table = np.frombuffer(data[rpm_start:rpm_end], "<f4").copy()

        grains_off = rpm_end
        if grains_off + 4 > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated grain table header ({grains_off + 4} > {len(data)})")
        n_grains = struct.unpack_from("<I", data, grains_off)[0]
        grains_start = grains_off + 4
        grains_end = grains_start + n_grains * 8
        if grains_end > len(data):
            raise SystemExit(f"{path} egoe[{idx}]: truncated grain table ({grains_end} > {len(data)})")
        grains = np.frombuffer(data[grains_start:grains_end], "<f8").copy()
        if len(grains) < 2:
            raise SystemExit(f"{path} egoe[{idx}]: expected at least 2 grain boundaries, found {len(grains)}")

        pos = grains_end

        if sr != RATE and len(pcm) > 0:
            scale = RATE / sr
            out_len = max(1, int(round(len(pcm) * scale)))
            src_pos = np.arange(out_len, dtype=np.float64) / scale
            pcm = _catmull_rom(pcm.astype(np.float64), src_pos).astype(np.float32)
            grains = grains * scale
            sr = RATE

        tracks.append(EgoeTrack(index=idx, version=ever, sample_rate=sr, pcm=pcm, rpm_table=rpm_table, grains=grains))
    return tracks


def cycle_rpm(grains: np.ndarray, sr: int = RATE) -> np.ndarray:
    """Each cycle's rpm from its length (a cycle is two crank turns)."""
    return 120.0 * sr / np.maximum(np.diff(grains), 1.0)


def smooth_rpm(r: np.ndarray) -> np.ndarray:
    """The recording's revs without its cycle-to-cycle jitter: a running median of 7 cycles, then a mean of 5."""
    n = len(r)
    med = np.array([np.sort(r[max(0, c - 3) : min(n, c + 4)])[len(r[max(0, c - 3) : min(n, c + 4)]) >> 1] for c in range(n)])
    return np.array([np.mean(med[max(0, c - 2) : min(n, c + 3)]) for c in range(n)])


class SweepWalk:
    """
    The granular player's walk through a sweep's cycles at fixed revs (`SweepPlayer` in granular-engine.ts): on into
    the next recorded cycle while it is within TRIGGER of the revs, else across, over one cycle, into a cycle recorded
    within WINDOW of them, picked at random.
    """

    def __init__(self, pcm: np.ndarray, grains: np.ndarray, seed: int):
        self.pcm = pcm.astype(np.float64)
        self.g = grains
        self.n = len(grains) - 1
        self.rs = smooth_rpm(cycle_rpm(grains))
        self.order = np.argsort(self.rs, kind="stable")
        self.sorted = self.rs[self.order]
        self.rng = np.random.default_rng(seed)

    def pick(self, r: float, not_c: int) -> int:
        lo = int(np.searchsorted(self.sorted, r * (1 - WINDOW)))
        hi = int(np.searchsorted(self.sorted, r * (1 + WINDOW)))
        if hi - lo < 4:
            at = int(np.searchsorted(self.sorted, r))
            lo = max(0, min(self.n - 6, at - 3))
            hi = min(self.n, lo + 6)
        k = lo + int(self.rng.integers(0, hi - lo))
        c = int(self.order[k])
        if c != not_c or hi - lo < 2:
            return c
        return int(self.order[k + 1 if k + 1 < hi else lo])

    def read(self, c: int, phase: np.ndarray) -> np.ndarray:
        return _catmull_rom(self.pcm, self.g[c] + phase * (self.g[c + 1] - self.g[c]))

    def alike(self, c: int, d: int) -> float:
        ph = (np.arange(COMPARE_POINTS) + 0.5) / COMPARE_POINTS
        x, y = self.read(c, ph), self.read(d, ph)
        return float(np.clip(np.dot(x, y) / (math.sqrt(np.dot(x, x) * np.dot(y, y)) + 1e-12), 0.0, 1.0))

    def render(self, r: float, n_samples: int) -> np.ndarray:
        period = 120.0 * RATE / r
        out = np.zeros(n_samples, dtype=np.float64)
        a, b, rho = self.pick(r, -1), -1, 0.0
        k = 0
        while True:
            s0 = int(math.ceil(k * period))
            s1 = min(n_samples, int(math.ceil((k + 1) * period)))
            if s0 >= n_samples:
                break
            phase = np.arange(s0, s1, dtype=np.float64) / period - k
            y = self.read(a, phase)
            if b >= 0:
                q = 0.5 * np.pi * phase
                co, si = np.cos(q), np.sin(q)
                y = (y * co + self.read(b, phase) * si) / np.sqrt(1 + 2 * rho * si * co)
            out[s0:s1] = y
            # The cycle boundary
            if b >= 0:
                a, b = b, -1
            nx = a + 1
            if nx < self.n and abs(self.rs[nx] / r - 1) <= TRIGGER:
                a = nx
            else:
                j = self.pick(r, nx)
                if nx < self.n:
                    a = nx
                if j != a:
                    b, rho = j, self.alike(a, j)
            k += 1
        return out


def walk_loop(walks: list[tuple[SweepWalk, float]], r: float, target_s: float) -> np.ndarray:
    """A seamless loop at `r` rpm: the walks mixed at their gains, a whole number of cycles long, its last cycle
    crossfaded into its first (the two at the same point of the crank's turn)."""
    period = 120.0 * RATE / r
    cycles = max(4, int(round(target_s * RATE / period)))
    n = int(round(cycles * period))
    x = int(round(period))
    y = sum(g * w.render(r, n + x) for w, g in walks)
    loop = y[:n].copy()
    t = np.linspace(0.0, 1.0, x, endpoint=False)
    loop[:x] = y[n : n + x] * np.cos(0.5 * np.pi * t) + y[:x] * np.sin(0.5 * np.pi * t)
    return loop.astype(np.float32)


def measure_firing_cents(loop: np.ndarray, target_rpm: float, sr: int = RATE) -> float:
    """Measure pitch error (in cents) of the strongest V6 firing harmonic (1.5x/3x/4.5x/6x) vs target_rpm."""
    x = loop.astype(np.float64)
    n_fft = 1 << (len(x) - 1).bit_length()
    sp = np.abs(np.fft.rfft(x * np.hanning(len(x)), n=n_fft))
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    f_rev = target_rpm / 60.0
    best_amp = -1.0
    best_cents = 0.0
    for order in (1.5, 3.0, 4.5, 6.0):
        fc = f_rev * order
        mask = (freqs >= fc * 0.96) & (freqs <= fc * 1.04)
        if not mask.any():
            continue
        sub = sp[mask]
        idx = int(np.argmax(sub))
        amp = float(sub[idx])
        if amp > best_amp:
            best_amp = amp
            f_meas = float(freqs[mask][idx])
            best_cents = 1200.0 * math.log2(f_meas / fc)
    return best_cents


def sweep_rms(track: EgoeTrack, lo_rpm: float, hi_rpm: float) -> float:
    """The sweep's RMS over its cycles recorded between lo_rpm and hi_rpm."""
    rs = smooth_rpm(cycle_rpm(track.grains))
    sel = np.nonzero((rs >= lo_rpm) & (rs <= hi_rpm))[0]
    if len(sel) == 0:
        return rms(track.pcm)
    a, b = int(track.grains[sel[0]]), int(track.grains[sel[-1] + 1])
    return rms(track.pcm[a:b])


def copy_auxiliary_layers(aux_dir: Path, out_dir: Path, mgu_ogg: Path | None, mgu_full_kw: float) -> dict[str, Any]:
    """Copy non-engine auxiliary layers (turbo, transmission, oneshots, skid, tc) from an existing bank."""
    aux_manifest = json.loads((aux_dir / "manifest.json").read_text(encoding="utf-8"))
    extra: dict[str, Any] = {"turbo": [], "transmission": [], "oneshots": []}

    for key in ("turbo", "transmission"):
        for entry in aux_manifest.get(key, []):
            src = aux_dir / entry["file"]
            if src.exists():
                shutil.copy2(src, out_dir / entry["file"])
                extra[key].append(dict(entry))

    for entry in aux_manifest.get("oneshots", []):
        if entry.get("role") == "limiter":
            continue  # limiter is derived directly from the BDL top-RPM loop
        src = aux_dir / entry["file"]
        if src.exists():
            shutil.copy2(src, out_dir / entry["file"])
            # Strip unrelated AC fsbName tags so manifest stays clean and accurate
            cleaned = {k: v for k, v in entry.items() if k != "fsbName"}
            extra["oneshots"].append(cleaned)

    if "skid" in aux_manifest:
        skid_out: dict[str, Any] = {}
        for view, sk in aux_manifest["skid"].items():
            src = aux_dir / sk["file"]
            if src.exists():
                shutil.copy2(src, out_dir / sk["file"])
                skid_out[view] = dict(sk)
        if skid_out:
            extra["skid"] = skid_out

    if "tractionControl" in aux_manifest:
        tc = aux_manifest["tractionControl"]
        src = aux_dir / tc["file"]
        if src.exists():
            shutil.copy2(src, out_dir / tc["file"])
            extra["tractionControl"] = dict(tc)

    if mgu_ogg is not None and mgu_ogg.exists():
        shutil.copy2(mgu_ogg, out_dir / "mgu.ogg")
        extra["mgu"] = {
            "file": "mgu.ogg",
            "channels": 1,
            "rms": 0.085,
            "baseRpm": 10000,
            "fullKw": mgu_full_kw,
            "gain": {"int": 0.34, "ext": 0.14},
        }

    return extra


def main() -> None:
    ap = argparse.ArgumentParser(description="Port a Codemasters EGO .bdl engine sound bundle into a LibreCorsa sound bank.")
    ap.add_argument("bdl", type=Path, help="Input .bdl bundle file (e.g. ford_2026.bdl)")
    ap.add_argument("out", type=Path, help="Output bank directory (e.g. public/cars/f12026-ford/audio)")
    ap.add_argument("--aux-dir", type=Path, default=None, help="Existing bank directory to copy turbo/trans/oneshots/skid/tc from")
    ap.add_argument("--mgu-ogg", type=Path, default=None, help="Optional MGU-K whine loop Ogg (e.g. public/cars/lc25/audio/mgu.ogg)")
    ap.add_argument("--mgu-full-kw", type=float, default=350.0, help="Full MGU-K power reference in kW (2026 F1: 350)")
    ap.add_argument("--anchors", type=str, default=",".join(str(r) for r in DEFAULT_ANCHORS), help="Comma-separated RPM anchor grid")
    ap.add_argument("--loop-seconds", type=float, default=LOOP_S, help="Target loop duration in seconds")
    ap.add_argument("--source", type=str, default="Codemasters EGO .bdl sound mod", help="Source attribution string for manifest.json")
    ap.add_argument("--ffmpeg", type=str, default=shutil.which("ffmpeg") or FFMPEG_DEFAULT, help="ffmpeg executable path")
    a = ap.parse_args()

    try:
        subprocess.run([a.ffmpeg, "-version"], check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError) as e:
        raise SystemExit(f"ffmpeg ({a.ffmpeg}) failed: {e}")

    anchors = sorted({int(x.strip()) for x in a.anchors.split(",") if x.strip()})
    tracks = parse_bdl(a.bdl)
    by_role = {role: tracks[i] for i, role in enumerate(TRACK_ROLES)}

    a.out.mkdir(parents=True, exist_ok=True)
    for old in a.out.glob("*.ogg"):
        old.unlink()

    # One gain per view brings its on-load mix to ON_RMS (the two microphones' recordings are not in phase with each
    # other, so their levels add as powers); the overrun keeps its recorded distance under the on-load sweep
    on_rms = {src: sweep_rms(by_role[(src, "on")], 6000, 12000) for src in ("engine", "exhaust")}
    mix: dict[str, dict[str, float]] = {}
    for view, shares in MIX.items():
        level = math.sqrt(sum((shares[src] * on_rms[src]) ** 2 for src in shares))
        if level <= 0.0 or not math.isfinite(level):
            raise SystemExit(f"{a.bdl}: on-load sweeps for view '{view}' are silent (RMS={level})")
        mix[view] = {src: round(shares[src] * ON_RMS / level, 4) for src in shares}
    print(f"Porting {a.bdl.name} -> {a.out}; view mix {mix}")

    granular_tracks: list[dict[str, Any]] = []
    for (src, layer), tr in by_role.items():
        fname = f"sweep_{src}_{layer}.ogg"
        encode_ogg(a.ffmpeg, tr.pcm, a.out / fname, quality=7)
        rs = smooth_rpm(cycle_rpm(tr.grains))
        if len(rs) == 0:
            raise SystemExit(f"{a.bdl}: track {src}/{layer} has no cycles (need at least 2 grain boundaries)")
        granular_tracks.append(
            {
                "file": fname,
                "layer": layer,
                "source": src,
                "samples": int(len(tr.pcm)),
                "grains": [round(float(g), 3) for g in tr.grains],
            }
        )
        print(f"  {fname:26s} {len(tr.pcm) / RATE:5.2f} s, {len(tr.grains) - 1} cycles, {rs.min():.0f}..{rs.max():.0f} rpm, rms {rms(tr.pcm):.3f}")

    engine_manifest: dict[str, list[dict[str, Any]]] = {"ext": [], "int": []}
    top_on_loop: np.ndarray | None = None
    for view in ("ext", "int"):
        for layer in ("on", "off"):
            for idx, rpm in enumerate(anchors):
                seed = ({"ext": 1, "int": 2}[view] * 10 + {"on": 1, "off": 2}[layer]) * 100003 + rpm
                walks = [(SweepWalk(by_role[(src, layer)].pcm, by_role[(src, layer)].grains, seed + i), mix[view][src]) for i, src in enumerate(("engine", "exhaust"))]
                loop = walk_loop(walks, float(rpm), a.loop_seconds)
                pk = float(np.max(np.abs(loop)))
                if pk > 0.98:
                    loop *= 0.98 / pk
                fname = f"engine_{view}_{layer}_{rpm}.ogg"
                encode_ogg(a.ffmpeg, loop, a.out / fname, quality=5)
                engine_manifest[view].append({"file": fname, "layer": layer, "rpm": rpm, "channels": 1, "rms": round(rms(loop), 4)})
                if view == "int" and layer == "on" and idx == len(anchors) - 1:
                    top_on_loop = loop.copy()
                cents = measure_firing_cents(loop, float(rpm))
                print(f"  {fname:26s} len={len(loop) / RATE:.3f}s rms={rms(loop):.4f} peak={pk:.3f} pitch={cents:+5.1f}c")

    aux = (
        copy_auxiliary_layers(a.aux_dir, a.out, a.mgu_ogg, a.mgu_full_kw)
        if a.aux_dir is not None
        else {"turbo": [], "transmission": [], "oneshots": []}
    )

    # Derive limiter stutter directly from the top-RPM on-load loop
    if top_on_loop is not None:
        lim_shot = derive_limiter_from_high_rpm(top_on_loop, freq_hz=12.5, dur_s=0.88)
        encode_ogg(a.ffmpeg, lim_shot, a.out / "oneshot_limiter.ogg", quality=4)
        aux["oneshots"].append(
            {
                "file": "oneshot_limiter.ogg",
                "role": "limiter",
                "channels": 1,
                "seconds": round(len(lim_shot) / RATE, 3),
                "peak": round(float(np.max(np.abs(lim_shot))), 3),
            }
        )

    manifest: dict[str, Any] = {
        "source": a.source,
        "sampleRate": RATE,
        "loopSeconds": a.loop_seconds,
        "engine": engine_manifest,
        "granular": {"tracks": granular_tracks, "mix": mix, "trigger": TRIGGER, "window": WINDOW},
        "turbo": aux["turbo"],
        "transmission": aux["transmission"],
        "oneshots": aux["oneshots"],
        "throttleCurve": THROTTLE_CURVE,
        # The recordings as the modder mixed them: no rpm/load filter or presence shelf of the player's on top
        "flatEngine": True,
        "driveline": {
            "kmhPerRadS": 1.296,
            "torqueRefNm": 2600,
            "coastTorqueRefNm": 950,
            "floor": 0.14,
            "gain": {"int": 0.80, "ext": 0.28},
        },
        "loadFilter": {"coastHz": 20000, "loadHz": 20000, "tauS": 0.022},
        "shift": {"style": "sequential", "cutS": 0.025},
        "lift": {"popMinRpm": 8200, "crackleMinRpm": 9000, "downshiftPopChance": 0.55},
        "limiterRetriggerS": 0.8,
    }
    if "skid" in aux:
        manifest["skid"] = aux["skid"]
    if "tractionControl" in aux:
        manifest["tractionControl"] = aux["tractionControl"]
    if "mgu" in aux:
        manifest["mgu"] = aux["mgu"]

    (a.out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in a.out.iterdir() if p.is_file())
    print(f"Done: {a.out} ({total_bytes / (1024 * 1024):.2f} MB, {len(list(a.out.glob('*.ogg')))} Ogg files)")


if __name__ == "__main__":
    main()
