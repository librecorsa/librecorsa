#!/usr/bin/env python3
"""
Engine Simulator's exhaust sound mixed outside the simulator, from dry takes.

Engine Simulator's synthesizer convolves each exhaust system's pressure with an impulse response (its silencer and
tail pipe) and sums the systems into one channel. Rendered with a one-sample response instead (the preset's
`impulse_response` set to `dirac.wav`, see scripts/audio/engine-sim/runtime-patches/README.md, "Dry takes") and with
one exhaust system's cylinders heard at a time (`ENGINE_AUDIO_CYLINDERS`), the takes are each system's pressure before
its silencer, and the convolution can be done here:

- through Engine Simulator's own responses it gives back the simulator's own render (on load the difference is 65 dB
  down, outside each loop's first 0.2 s, where the simulator's loop crossfade sits);
- through responses computed from a modelled pipe and silencer (`exhaust_response.py`), the exhaust is my own;
- with each cylinder's take on its own (the idle), each cylinder's level can drift slowly (`--wander`), which the
  preset's fixed `sound_attenuation` can't;
- with each bank's exhaust on its own, the two banks can go to the two ears (`--stereo`).

The renders must use `ENGINE_AUDIO_OWN_NOISE=1`, so every take is the same simulation (the patch's README). The
simulation itself does not change (the dynamometer's torque and the take's revs are the same in every take), so
nothing here moves the torque.

Outputs are 32-bit WAVs at the volume a wet render would have had (`--volume`, the generator's 0.0015), laid out as
the simulator writes them: a bank folder (`rpm_*/load_*.wav` and its EngineAudioBank.json) and takes with their
`.rpm.csv`, so `import_engine_sim_bank.py` reads them as it reads the simulator's own.

  python3 engine_sim_dry_mix.py --out DIR --dry-volume 0.05 --response es \\
      --bank NEAR_BANK FAR_BANK --take race-hold NEAR.wav FAR.wav \\
      --cylinder-take free-idle 0.2 c0.wav ... c7.wav
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import shutil
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("exhaust_response", HERE / "exhaust_response.py")
assert _spec and _spec.loader
XR = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(XR)

RATE = 48000
# Engine Simulator's responses, as the preset names them: the near bank through the first, the far bank the second
ES_IRS = ("minimal_muffling_01", "minimal_muffling_02")
# The two banks' cylinders, as the preset numbers them (cylinders 0-3 into exhaust system 0, 4-7 into 1)
SYSTEM_OF_CYLINDER = (0, 0, 0, 0, 1, 1, 1, 1)


def read_wav(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        ch, sw, n = w.getnchannels(), w.getsampwidth(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        x = np.frombuffer(raw, "<i2").astype(np.float64) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, "<i4").astype(np.float64) / 2147483648.0
    else:
        raise SystemExit(f"{path}: {sw * 8}-bit WAV is not supported")
    return x.reshape(-1, ch)[:, 0]


def write_wav(path: Path, x: np.ndarray) -> None:
    """32-bit PCM, mono (n,) or stereo (n, 2)"""
    x = np.atleast_2d(x.T).T if x.ndim == 1 else x
    peak = float(np.max(np.abs(x)))
    if peak >= 1.0:
        raise SystemExit(f"{path}: peak {peak:.3f} would clip; lower --volume")
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(x.shape[1])
        w.setsampwidth(4)
        w.setframerate(RATE)
        w.writeframes(np.round(x * 2147483647.0).astype("<i4").tobytes())


def es_response(ir_dir: Path, name: str) -> np.ndarray:
    """One of Engine Simulator's responses as its synthesizer loads it: int16 samples read at the output rate (no
    resampling), cut after the last sample over 100, at most 10000 samples. Relative to the dry takes' one-sample
    response, which has the same `volume`, so the 0.01 cancels"""
    with wave.open(str(ir_dir / f"{name}.wav"), "rb") as w:
        a = np.frombuffer(w.readframes(w.getnframes()), "<i2").reshape(-1, w.getnchannels())[:, 0].astype(np.float64)
    last = int(np.nonzero(np.abs(a) > 100)[0][-1]) + 1
    return a[: min(10000, last)] / 32767.0


def octave_smooth(mag2: np.ndarray, f: np.ndarray, width: float = 1.0) -> np.ndarray:
    """Power spectrum averaged over `width` octaves about each frequency"""
    out = np.empty_like(mag2)
    c = np.concatenate([[0.0], np.cumsum(mag2)])
    lo = np.searchsorted(f, f * 2 ** (-width / 2))
    hi = np.searchsorted(f, f * 2 ** (width / 2), side="right")
    hi = np.maximum(hi, lo + 1)
    out[:] = (c[hi] - c[lo]) / (hi - lo)
    return out


def minimum_phase(mag: np.ndarray, n: int) -> np.ndarray:
    """The causal, minimum-phase impulse response (length n) of an rfft magnitude, by the real cepstrum"""
    logm = np.log(np.maximum(mag, 1e-9))
    cep = np.fft.irfft(logm, n)
    fold = np.zeros(n)
    fold[0] = cep[0]
    fold[1:n // 2] = 2 * cep[1:n // 2]
    fold[n // 2] = cep[n // 2]
    return np.fft.irfft(np.exp(np.fft.rfft(fold)), n)


def own_responses(spec_path: Path, es: list[np.ndarray]) -> list[np.ndarray]:
    """Each system's response from its modelled pipe and silencer: its resonances and losses, and its echoes in time,
    are the model's. Its balance over each octave is the simulator's response it replaces (a minimum-phase
    correction, smooth over an octave), so the bank's broad colour and the low end the cylinders' levels gave it stay
    where they were; the energy too, so the banks' balance is the preset's"""
    specs = json.loads(spec_path.read_text())["systems"]
    out = []
    n = 1 << 15
    f = np.fft.rfftfreq(n, 1.0 / RATE)
    for spec, ref in zip(specs, es):
        h = XR.response(spec)
        want = octave_smooth(np.abs(np.fft.rfft(ref, n)) ** 2, f)
        have = octave_smooth(np.abs(np.fft.rfft(h, n)) ** 2, f)
        corr = minimum_phase(np.sqrt(want / np.maximum(have, 1e-30)), n)[: int(0.05 * RATE)]
        corr[-int(0.01 * RATE):] *= np.cos(np.linspace(0, np.pi / 2, int(0.01 * RATE))) ** 2
        h = np.convolve(h, corr)[: len(h)]
        out.append(h * math.sqrt(float(np.sum(ref ** 2)) / float(np.sum(h ** 2))))
    return out


def convolve(x: np.ndarray, h: np.ndarray, circular: bool) -> np.ndarray:
    """`circular` for a seamless loop (it stays seamless), linear (cut to length) for a take"""
    n = len(x)
    if circular:
        if len(h) > n:
            raise SystemExit("a response longer than the loop")
        return np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(h, n), n)
    m = 1 << int(math.ceil(math.log2(n + len(h) - 1)))
    return np.fft.irfft(np.fft.rfft(x, m) * np.fft.rfft(h, m), m)[:n]


def wander_gains(n: int, cylinders: int, depth_db: float, seconds: float, seed: int) -> np.ndarray:
    """(cylinders, n) gains, each cylinder's level drifting about its own by up to `depth_db`: smoothed noise with a
    time constant near `seconds`, so one cycle's pattern of loud and quiet cylinders is never the next one's, and it
    has moved on within a second or two. Its mean in dB is 0, so each cylinder keeps its preset level on average"""
    rng = np.random.default_rng(seed)
    step = int(0.01 * RATE)
    m = n // step + 4
    out = np.empty((cylinders, n))
    for c in range(cylinders):
        w = rng.standard_normal(m + 400)
        # Two one-pole smoothings: a drift with no corners
        a = math.exp(-0.01 / max(0.02, seconds))
        for _ in range(2):
            y = np.empty_like(w)
            acc = 0.0
            for i, v in enumerate(w):
                acc = a * acc + (1 - a) * v
                y[i] = acc
            w = y
        w = w[400:]
        w = (w - w.mean()) / (np.abs(w).max() + 1e-12)
        db = depth_db * w
        t = np.arange(n) / step
        out[c] = 10 ** (np.interp(t, np.arange(len(db)), db) / 20)
    return out


def mix(parts: list[np.ndarray], systems: list[int], irs: list[np.ndarray], circular: bool, stereo: float | None) -> np.ndarray:
    """Each part (one system's or one cylinder's dry signal) through its system's response, summed; with `stereo`,
    system 0 to the left and 1 to the right by `stereo` (0 both in the middle, 1 each in one ear), the band under
    250 Hz kept in the middle (a wavelength longer than the car, heard alike by both ears)"""
    per_system: dict[int, np.ndarray] = {}
    for x, s in zip(parts, systems):
        per_system[s] = per_system.get(s, 0) + x
    wet = {s: convolve(x, irs[s], circular) for s, x in per_system.items()}
    if stereo is None:
        return sum(wet.values())
    n = len(next(iter(wet.values())))
    f = np.fft.rfftfreq(n, 1.0 / RATE)
    hi = 1.0 / (1.0 + (250.0 / np.maximum(f, 1e-3)) ** 4)  # the share above 250 Hz, smooth
    left = np.zeros(n)
    right = np.zeros(n)
    for s, y in wet.items():
        side = -1.0 if s == 0 else 1.0
        spec = np.fft.rfft(y)
        low = np.fft.irfft(spec * (1 - hi), n)
        high = np.fft.irfft(spec * hi, n)
        # Equal power across the pan: at 1 the high band is wholly in its own ear
        p = 0.5 * (1 + side * stereo)
        left += low * math.sqrt(0.5) + high * math.sqrt(1 - p)
        right += low * math.sqrt(0.5) + high * math.sqrt(p)
    return np.stack([left, right], axis=1) * math.sqrt(2.0)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--dry-volume", type=float, required=True, help="ENGINE_AUDIO_SYNTH_VOLUME / --volume of the dry renders")
    ap.add_argument("--volume", type=float, default=0.0015, help="The wet render's volume to write at (the generator's)")
    ap.add_argument("--response", choices=("es", "own"), default="es")
    ap.add_argument("--es-irs", type=Path, help="Engine Simulator's es/sound-library/new (for --response es, and the level of --response own)")
    ap.add_argument("--own", type=Path, help="JSON {\"systems\": [spec, spec]} for exhaust_response.response (--response own)")
    ap.add_argument("--bank", type=Path, nargs=2, metavar=("NEAR", "FAR"), help="One dry bank per exhaust system")
    ap.add_argument("--take", nargs=3, action="append", default=[], metavar=("NAME", "NEAR", "FAR"), help="A dry take per exhaust system")
    ap.add_argument("--cylinder-take", nargs=10, action="append", default=[], metavar="X",
                    help="NAME DRY_VOLUME C0 ... C7: one dry take per cylinder (rendered at their own volume)")
    ap.add_argument("--wander", type=float, nargs=3, metavar=("DB", "SECONDS", "SEED"),
                    help="On cylinder takes: each cylinder's level drifts by up to DB, over about SECONDS")
    ap.add_argument("--wander-about", metavar="LEVELS",
                    help="With --wander: the preset's sound_attenuation per cylinder (comma list); each cylinder then "
                         "drifts about their mean instead of about its own level, so no cylinder is always the loud one")
    ap.add_argument("--stereo", type=float, metavar="WIDTH", help="Two channels, the near bank left and the far right (0-1)")
    args = ap.parse_args()

    if args.es_irs is None:
        raise SystemExit("--es-irs is needed (Engine Simulator's responses, or the level for --response own)")
    es = [es_response(args.es_irs, n) for n in ES_IRS]
    irs = es if args.response == "es" else own_responses(args.own, es)
    out: Path = args.out
    out.mkdir(parents=True, exist_ok=True)

    if args.bank:
        near, far = args.bank
        k = args.volume / args.dry_volume
        bank_out = out / "bank"
        for wav in sorted(near.glob("rpm_*/load_*.wav")):
            rel = wav.relative_to(near)
            a, b = read_wav(wav), read_wav(far / rel)
            if len(a) != len(b):
                raise SystemExit(f"{rel}: the two systems' loops differ in length (not the same run)")
            write_wav(bank_out / rel, mix([a, b], [0, 1], irs, True, args.stereo) * k)
        for meta in near.glob("*.json"):
            shutil.copy(meta, bank_out / meta.name)
        print(f"bank: {len(list(bank_out.glob('rpm_*/load_*.wav')))} loops")

    for name, near, far in args.take:
        a, b = read_wav(Path(near)), read_wav(Path(far))
        if len(a) != len(b):
            raise SystemExit(f"{name}: the two takes differ in length (not the same run)")
        y = mix([a, b], [0, 1], irs, False, args.stereo) * (args.volume / args.dry_volume)
        write_wav(out / f"{name}.wav", y)
        shutil.copy(Path(near).with_suffix(".rpm.csv"), out / f"{name}.rpm.csv")
        print(f"take {name}: {len(a) / RATE:.1f} s")

    for spec in args.cylinder_take:
        name, vol, paths = spec[0], float(spec[1]), [Path(p) for p in spec[2:]]
        xs = [read_wav(p) for p in paths]
        if len({len(x) for x in xs}) != 1:
            raise SystemExit(f"{name}: the cylinder takes differ in length (not the same run)")
        if args.wander:
            g = wander_gains(len(xs[0]), len(xs), args.wander[0], args.wander[1], int(args.wander[2]))
            if args.wander_about:
                lv = np.array([float(v) for v in args.wander_about.split(",")])
                if len(lv) != len(xs):
                    raise SystemExit("--wander-about needs one level per cylinder take")
                g = g * (np.exp(np.mean(np.log(lv))) / lv)[:, None]
            xs = [x * g[i] for i, x in enumerate(xs)]
        y = mix(xs, list(SYSTEM_OF_CYLINDER), irs, False, args.stereo) * (args.volume / vol)
        write_wav(out / f"{name}.wav", y)
        shutil.copy(paths[0].with_suffix(".rpm.csv"), out / f"{name}.rpm.csv")
        print(f"cylinder take {name}: {len(xs[0]) / RATE:.1f} s" + (f", wander {args.wander[0]} dB over {args.wander[1]} s" if args.wander else ""))


if __name__ == "__main__":
    main()
