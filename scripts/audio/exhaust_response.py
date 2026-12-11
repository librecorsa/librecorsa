#!/usr/bin/env python3
"""
Our own exhaust impulse responses, computed from a modelled pipe and silencer instead of taken from a library.

The exhaust after the collector is a chain of one-dimensional acoustic elements, each a two-port (the transfer-matrix
method of duct acoustics: pressure and volume velocity at one end from the other):

  collector  ->  down-pipe (L1, d1)  ->  silencer (straight-through, perforated core in fibre)  ->  tail pipe (L2, d2)
             ->  open end, radiating

- A uniform pipe of length L and area S, with characteristic impedance Z = rho c / S and a lossy wavenumber
  k = w / c - j alpha(f) (visco-thermal wall loss, rising with the square root of frequency):
  [[cos kL, j Z sin kL], [j sin kL / Z, cos kL]].
- The silencer's core is a pipe of the down-pipe's bore whose wall leaks into a fibre-filled chamber: modelled as a
  pipe with a complex wavenumber whose attenuation rises with frequency up to the fibre's flow resistance (dB per metre
  over frequency, `fibre_db_m`), so it takes the highs and mids out without reflecting them back (a straight-through
  race silencer, not a reflective chamber).
- The open end radiates with the unflanged pipe's impedance, Z_r = Z ((ka)^2 / 4 + j 0.61 ka) at low ka, taken as
  x / (1 + x) of that x so it tends to Z (an end that no longer reflects) above ka = 1 instead of growing without
  bound.
- The engine side is a pressure source: what Engine Simulator hands its synthesizer is each cylinder's exhaust
  primary pressure (the dry takes), so the response is from that pressure, through a series resistance of
  `source_x` times the down-pipe's characteristic impedance (the collector's own loss), into the pipe.

The response is the far-field pressure per unit pressure at the collector, j w rho U_end / (4 pi r), on a fine
frequency grid; the impulse response is its inverse transform, cut to a fade-out. The gas is hot (c from the exhaust
temperature), so every length sounds shorter than it would cold. All values are mine [design], set to a GT3 class
layout (a short system ending at the rear diffuser), and blind-tested against Engine Simulator's own responses.
"""

from __future__ import annotations

import math

import numpy as np

RATE = 48000


def gas(temp_k: float) -> tuple[float, float]:
    """Speed of sound (m/s) and density (kg/m3) of exhaust gas at `temp_k`, as air (gamma 1.35, R 287)"""
    c = math.sqrt(1.35 * 287.0 * temp_k)
    rho = 101325.0 / (287.0 * temp_k)
    return c, rho


def pipe(f: np.ndarray, length: float, diameter: float, c: float, rho: float, extra_db_m: np.ndarray | None = None) -> np.ndarray:
    """Transfer matrix (n, 2, 2) of a uniform lossy pipe; `extra_db_m` adds an attenuation per metre per frequency"""
    s = math.pi * diameter ** 2 / 4.0
    z = rho * c / s
    w = 2 * np.pi * np.maximum(f, 1e-3)
    # Visco-thermal wall loss, the usual 3e-5 sqrt(f) / a (nepers per metre, a the radius) scaled for hot gas
    alpha = 3.0e-5 * np.sqrt(np.maximum(f, 0.0)) / (diameter / 2.0) * 1.5
    if extra_db_m is not None:
        alpha = alpha + extra_db_m / 8.686
    k = w / c - 1j * alpha
    t = np.empty((len(f), 2, 2), dtype=complex)
    t[:, 0, 0] = np.cos(k * length)
    t[:, 0, 1] = 1j * z * np.sin(k * length)
    t[:, 1, 0] = 1j * np.sin(k * length) / z
    t[:, 1, 1] = np.cos(k * length)
    return t


def chain(*mats: np.ndarray) -> np.ndarray:
    out = mats[0]
    for m in mats[1:]:
        out = np.einsum("nij,njk->nik", out, m)
    return out


def response(spec: dict, n_fft: int = 1 << 15) -> np.ndarray:
    """The exhaust's impulse response at RATE for `spec` (lengths in m, diameters in m, temperature in K)"""
    c, rho = gas(spec["temp_k"])
    f = np.fft.rfftfreq(n_fft, 1.0 / RATE)
    fibre = spec["fibre_db_m"] * np.clip(f / spec["fibre_hz"], 0.0, 1.0) ** spec.get("fibre_slope", 1.0)
    t = chain(
        pipe(f, spec["down_l"], spec["down_d"], c, rho),
        pipe(f, spec["silencer_l"], spec["down_d"], c, rho, extra_db_m=fibre),
        pipe(f, spec["tail_l"], spec["tail_d"], c, rho),
    )
    s_end = math.pi * spec["tail_d"] ** 2 / 4.0
    z_end = rho * c / s_end
    ka = 2 * np.pi * f / c * spec["tail_d"] / 2.0
    x = ka ** 2 / 4.0 + 1j * 0.61 * ka
    z_rad = z_end * x / (1.0 + x)
    z_src = spec["source_x"] * rho * c / (math.pi * spec["down_d"] ** 2 / 4.0)
    # Load seen at the inlet, and the volume velocity that reaches the open end, per unit source pressure
    a, b, cc, d = t[:, 0, 0], t[:, 0, 1], t[:, 1, 0], t[:, 1, 1]
    z_in = (a * z_rad + b) / (cc * z_rad + d)
    u_in = 1.0 / (z_src + z_in)
    u_end = u_in / (cc * z_rad + d)
    p_far = 1j * 2 * np.pi * f * rho * u_end / (4 * np.pi * spec.get("distance_m", 3.0))
    p_far[0] = 0.0
    ir = np.fft.irfft(p_far, n_fft)
    n = int(spec.get("length_s", 0.2) * RATE)
    ir = ir[:n]
    fade = int(0.02 * RATE)
    ir[-fade:] *= np.cos(np.linspace(0, np.pi / 2, fade)) ** 2
    return ir / (np.sqrt(np.sum(ir ** 2)) + 1e-30)
