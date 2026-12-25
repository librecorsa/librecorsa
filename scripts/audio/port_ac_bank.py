#!/usr/bin/env python3
"""
Port Assetto Corsa FMOD Studio (.bank / FSB5) car sound mods into LibreCorsa's Web Audio bank format.

Decodes embedded FSB5 audio streams (PCM16 or FMOD Vorbis) directly without requiring the Windows
FMOD runtime, inspects FMOD Studio PMLB parameter layouts and INST autopitch reference RPMs when
requested, resamples each loop to match its FMOD autopitch root at the manifest anchor RPM, creates
click-free equal-power crossfaded loops, levels RMS across the RPM range, and encodes Ogg Vorbis
via /opt/homebrew/bin/ffmpeg. `--ffmpeg none` decodes and encodes with soundfile instead (the built-in codec: no
ffmpeg or libvorbis, as the mod importer runs it on a player's machine).

Usage:
  uv run --python 3.14 --no-project --with numpy --with scipy --with fsb5 python -P scripts/audio/port_ac_bank.py --list "/path/to/car.bank"
  uv run --python 3.14 --no-project --with numpy --with scipy --with fsb5 python -P scripts/audio/port_ac_bank.py --car bmw-m4-gt3
  uv run --python 3.14 --no-project --with numpy --with scipy --with fsb5 python -P scripts/audio/port_ac_bank.py --all
"""

from __future__ import annotations

import argparse
import base64
import errno
import io
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import traceback
import wave
import zlib
from collections.abc import Callable
from pathlib import Path
from typing import Any

import fsb5
import numpy as np
from scipy import signal

RATE = 48000
LOOP_S = 2.4
XFADE_S = 0.25
FFMPEG_DEFAULT = "/opt/homebrew/bin/ffmpeg"

REPO_ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = Path(__file__).resolve().parent / "car_configs.json"
BANKS_ROOT = Path(os.environ.get("AC_BANKS_DIR") or (Path.home() / "Downloads"))


def resolve_bank_path(raw: str | Path, banks_root: Path = BANKS_ROOT) -> Path:
    p = Path(raw).expanduser()
    return p if p.is_absolute() else banks_root / p


# FSB5's codec number for FMOD's own ADPCM (FADPCM), which fsb5 has no name for
FSB5_FADPCM = 16


def _looks_like_fsb5_header(raw: bytes, idx: int) -> tuple[bool, int]:
    """Return (True, declared_size) when raw[idx:] starts with a plausible FSB5 container header."""
    if idx + 60 > len(raw):
        return False, 0
    version, num_samples, sh_size, nt_size, data_size, _mode = struct.unpack_from("<6I", raw, idx + 4)
    if version not in (0, 1):
        return False, 0
    hdr_size = 64 if version == 0 else 60
    if idx + hdr_size > len(raw):
        return False, 0
    if raw[idx + 28 : idx + 36] != b"\x00" * 8:
        return False, 0
    if num_samples > 65535 or sh_size < num_samples * 8:
        return False, 0
    return True, hdr_size + sh_size + nt_size + data_size


def load_fsbs_from_bank(bank_path: str | Path) -> tuple[list[tuple[fsb5.FSB5, Any]], bytes]:
    """Load all FSB5 containers embedded in an FMOD .bank file and return [(fsb, sample), ...] plus raw bytes.

    A container in FADPCM (`decode_fadpcm`) is read with its codec number standing in as one fsb5 knows (the sample
    headers and data don't depend on it), then given back its own: its `header.mode` is 16"""
    raw = Path(bank_path).read_bytes()
    items: list[tuple[fsb5.FSB5, Any]] = []
    counts: list[int] = []
    pos = 0
    while True:
        idx = raw.find(b"FSB5", pos)
        if idx < 0:
            break
        pos = idx + 4
        try:
            fadpcm = idx + 28 <= len(raw) and struct.unpack_from("<I", raw, idx + 24)[0] == FSB5_FADPCM
            if fadpcm:
                patched = bytearray(raw[idx:])
                struct.pack_into("<I", patched, 24, 0)
                f = fsb5.FSB5(bytes(patched))
                f.header = f.header._replace(mode=FSB5_FADPCM)
            else:
                f = fsb5.FSB5(raw[idx:])
            for s in f.samples:
                items.append((f, s))
            counts.append(len(f.samples))
            if f.raw_size > 4:
                pos = idx + f.raw_size
        except Exception:
            is_fsb, declared_size = _looks_like_fsb5_header(raw, idx)
            if is_fsb:
                counts.append(0)
                if declared_size > 4 and idx + declared_size <= len(raw):
                    pos = idx + declared_size
            continue
    if not items:
        raise ValueError(f"No valid FSB5 container found inside {bank_path}")
    _FSB5_COUNTS[str(Path(bank_path).resolve())] = counts
    return items, raw


# How many subsounds each FSB5 container of a bank holds, in the order load_fsbs_from_bank reads them (by the bank's
# resolved path): a bank whose recordings are split over several containers (PCM and Vorbis, as many mods' are) numbers
# each recording within its own container, and FmodEventTables turns that into load_fsbs_from_bank's index
_FSB5_COUNTS: dict[str, list[int]] = {}


def fsb5_container_counts(bank_path: str | Path) -> list[int]:
    key = str(Path(bank_path).resolve())
    if key not in _FSB5_COUNTS:
        try:
            load_fsbs_from_bank(bank_path)
        except ValueError:
            _FSB5_COUNTS[key] = []
    return _FSB5_COUNTS[key]


def guids_txt_for(bank_path: str | Path) -> Path | None:
    """The GUIDs.txt naming a bank's events: the one beside it (any case), else, for a car in the game's own folders
    (content/cars/<car>/sfx/<car>.bank: Kunos's cars bring none of their own), the game's content/sfx/GUIDs.txt"""
    sfx = Path(bank_path).parent
    for d in (sfx, sfx.parent.parent.parent / "sfx" if sfx.parent.parent.name.lower() == "cars" else None):
        if d is None or not d.is_dir():
            continue
        found = next((f for f in d.iterdir() if f.name.lower() == "guids.txt" and f.is_file()), None)
        if found is not None:
            return found
    return None


# ---------------------------------------------------------------------------------------------------------------------
# FMOD's FADPCM (FSB5 codec 16), which neither fsb5 nor ffmpeg decodes. Each channel is a run of 0x8C-byte frames,
# interleaved frame by frame: a frame is a 12-byte header (eight 4-bit predictor indices, eight 4-bit shifts, and the
# two previous output samples, so that every frame decodes on its own) and 256 4-bit residuals, in eight groups of 32
# that each use one predictor and one shift. A sample is (residual << (6 + shift) + c1 * s[-1] - c2 * s[-2]) >> 6,
# clamped to 16 bits: XA/PSX ADPCM's second-order predictors. The layout and predictor table are those vgmstream
# documents for FMOD's codec. Each frame's header repeats the last two samples of the frame before it, so a decode can
# check itself: `fadpcm_continuity` is how often they agree (1.0 for a faithful decode)
# ---------------------------------------------------------------------------------------------------------------------

FADPCM_FRAME = 0x8C
FADPCM_SAMPLES = 256
# (c1, c2) by predictor index (an index past 6 wraps round: 9 is 2)
FADPCM_COEFS = np.array([[0, 0], [60, 0], [122, 60], [115, 52], [98, 55], [0, 0], [0, 0]], np.int64)


def _fadpcm_frames(data: bytes, channels: int) -> np.ndarray:
    n = len(data) // FADPCM_FRAME
    n -= n % max(1, channels)
    return np.frombuffer(data, np.uint8, n * FADPCM_FRAME).reshape(n, FADPCM_FRAME)


def _fadpcm_decode_frames(fr: np.ndarray) -> np.ndarray:
    """Frames (n, 0x8C) decoded to (n, 256) int16, every frame at once (each starts from its own header)"""
    head = fr[:, :12].copy()
    coefs = head[:, 0:4].view("<u4")[:, 0].astype(np.int64)
    shifts = head[:, 4:8].view("<u4")[:, 0].astype(np.int64)
    h1 = head[:, 8:10].view("<i2")[:, 0].astype(np.int64)
    h2 = head[:, 10:12].view("<i2")[:, 0].astype(np.int64)
    words = fr[:, 12:].copy().view("<u4").astype(np.int64)
    out = np.empty((len(fr), FADPCM_SAMPLES), np.int16)
    for g in range(8):
        index = ((coefs >> (4 * g)) & 0xF) % 7
        c1, c2 = FADPCM_COEFS[index, 0], FADPCM_COEFS[index, 1]
        scale = 6 + ((shifts >> (4 * g)) & 0xF)
        for j in range(4):
            w = words[:, 4 * g + j]
            for k in range(8):
                nib = (w >> (4 * k)) & 0xF
                nib = np.where(nib >= 8, nib - 16, nib)
                s = np.clip(((nib << scale) + h1 * c1 - h2 * c2) >> 6, -32768, 32767)
                out[:, 32 * g + 8 * j + k] = s
                h2, h1 = h1, s
    return out


def decode_fadpcm(data: bytes, channels: int, frames: int) -> np.ndarray:
    """A FADPCM subsound's bytes as float32 (frames, channels), at its own rate"""
    fr = _fadpcm_frames(data, channels)
    pcm = _fadpcm_decode_frames(fr)
    ch = max(1, channels)
    x = np.stack([pcm[c::ch].reshape(-1) for c in range(ch)], axis=1)
    if frames and frames < len(x):
        x = x[:frames]
    return x.astype(np.float32) / 32768.0


def fadpcm_continuity(data: bytes, channels: int) -> float:
    """The share of FADPCM frames whose header's two previous samples are the last two the frame before decoded to
    (within one step): a check of the decoder against the encoder's own bookkeeping"""
    fr = _fadpcm_frames(data, channels)
    pcm = _fadpcm_decode_frames(fr).astype(np.int64)
    ch = max(1, channels)
    hist = fr[:, 8:12].copy().view("<i2").astype(np.int64)
    ok = n = 0
    for c in range(ch):
        p, h = pcm[c::ch], hist[c::ch]
        if len(p) < 2:
            continue
        good = (np.abs(h[1:, 0] - p[:-1, -1]) <= 1) & (np.abs(h[1:, 1] - p[:-1, -2]) <= 1)
        ok += int(good.sum())
        n += len(good)
    return ok / n if n else 1.0


# ---------------------------------------------------------------------------------------------------------------------
# The built-in codec (`--ffmpeg none`, what the mod importer uses): no ffmpeg and no libvorbis on the machine, so a
# player's launcher can port a bank on Windows, macOS and Linux alike. soundfile's wheel carries libsndfile, with Ogg
# Vorbis in it, on each of them. FMOD stores a Vorbis sample as bare audio packets and names its setup header by a
# CRC32 of it (fsb5's table: the libvorbisenc quality, channels and rate that made it). libsndfile's encoder is
# libvorbisenc, so encoding a moment of silence at that quality makes the same setup header, checked against the CRC;
# the identification and comment headers and the Ogg pages around the packets are written here. fsb5's own rebuild
# (the hand-made configs' ports) calls libvorbis through ctypes instead, which a stock Windows has no copy of.
# ---------------------------------------------------------------------------------------------------------------------

# Bits reversed in each byte: the Ogg page checksum is zlib's CRC32 with its bits the other way round
_REV8 = bytes(int(f"{i:08b}"[::-1], 2) for i in range(256))
# A Vorbis setup header by its CRC32: (header, short block size, long block size, each mode's long-block flag)
_VORBIS_SETUPS: dict[int, tuple[bytes, int, int, list[int]]] = {}


class SampleError(ValueError):
    """A subsound of the bank that can't be decoded: the automatic config leaves it out and picks again"""

    def __init__(self, index: int, name: str, why: str) -> None:
        super().__init__(f"its sample {name} can't be decoded ({why})")
        self.index = index


def _ogg_crc(data: bytes) -> int:
    c = zlib.crc32(data.translate(_REV8), 0xFFFFFFFF) ^ 0xFFFFFFFF
    return int(f"{c:032b}"[::-1], 2)


def _ogg_packets(data: bytes) -> list[bytes]:
    """The packets of an Ogg stream, in order (one logical stream)"""
    pos, packets, cur = 0, [], b""
    while pos + 27 <= len(data) and data[pos : pos + 4] == b"OggS":
        nseg = data[pos + 26]
        body = pos + 27 + nseg
        for size in data[pos + 27 : body]:
            cur += data[body : body + size]
            body += size
            if size < 255:
                packets.append(cur)
                cur = b""
        pos = body
    return packets


class _Bits:
    """Vorbis's bit reader: least significant bit first"""

    def __init__(self, data: bytes) -> None:
        self.v = int.from_bytes(data, "little")
        self.p = 0
        self.n = len(data) * 8

    def read(self, n: int) -> int:
        if self.p + n > self.n:
            raise ValueError("the setup header ends early")
        r = (self.v >> self.p) & ((1 << n) - 1)
        self.p += n
        return r


def _vorbis_modes(setup: bytes, channels: int) -> list[int]:
    """Each mode's long-block flag, read past the codebooks, floors, residues and mappings (Vorbis I spec, 4.2.4): an
    audio packet's first bits name its mode, so its block size and the stream's granule positions follow from these"""
    b = _Bits(setup)
    if b.read(8) != 5:
        raise ValueError("not a setup header")
    b.read(48)
    for _ in range(b.read(8) + 1):
        if b.read(24) != 0x564342:
            raise ValueError("a codebook's sync pattern is missing")
        dims, entries = b.read(16), b.read(24)
        if b.read(1):  # ordered
            b.read(5)
            done = 0
            while done < entries:
                done += b.read((entries - done).bit_length())
        else:
            sparse = b.read(1)
            for _ in range(entries):
                if not sparse or b.read(1):
                    b.read(5)
        lookup = b.read(4)
        if lookup in (1, 2):
            b.read(64)
            value_bits = b.read(4) + 1
            b.read(1)
            if lookup == 1:
                n = int(entries ** (1.0 / dims))
                while (n + 1) ** dims <= entries:
                    n += 1
                while n**dims > entries:
                    n -= 1
            else:
                n = entries * dims
            b.read(n * value_bits)
        elif lookup:
            raise ValueError(f"codebook lookup type {lookup}")
    for _ in range(b.read(6) + 1):
        b.read(16)
    for _ in range(b.read(6) + 1):
        kind = b.read(16)
        if kind == 0:
            b.read(54)
            for _ in range(b.read(4) + 1):
                b.read(8)
        elif kind == 1:
            classes = [b.read(4) for _ in range(b.read(5))]
            dims_of = []
            for _ in range(max(classes) + 1 if classes else 0):
                dims_of.append(b.read(3) + 1)
                sub = b.read(2)
                if sub:
                    b.read(8)
                b.read(8 << sub)
            b.read(2)
            range_bits = b.read(4)
            b.read(range_bits * sum(dims_of[c] for c in classes))
        else:
            raise ValueError(f"floor type {kind}")
    for _ in range(b.read(6) + 1):
        if b.read(16) > 2:
            raise ValueError("residue type")
        b.read(72)
        n_classes = b.read(6) + 1
        b.read(8)
        cascades = []
        for _ in range(n_classes):
            low = b.read(3)
            cascades.append((b.read(5) if b.read(1) else 0) * 8 + low)
        b.read(8 * sum(bin(c).count("1") for c in cascades))
    channel_bits = (channels - 1).bit_length()
    for _ in range(b.read(6) + 1):
        if b.read(16) != 0:
            raise ValueError("mapping type")
        submaps = b.read(4) + 1 if b.read(1) else 1
        if b.read(1):
            b.read((b.read(8) + 1) * 2 * channel_bits)
        if b.read(2):
            raise ValueError("a mapping's reserved bits are set")
        if submaps > 1:
            b.read(4 * channels)
        b.read(24 * submaps)
    modes = []
    for _ in range(b.read(6) + 1):
        modes.append(b.read(1))
        b.read(40)
    if not b.read(1):
        raise ValueError("the setup header's framing bit is missing")
    return modes


# Precomputed Vorbis setup headers for FMOD qualities 1..9 (libvorbisenc quality < 0.0, which libsndfile rejects).
# Format: zlib-compressed sequence of <IHHH (crc32, short_block, long_block, setup_len) + setup_bytes.
_VORBIS_LOW_Q_SETUPS_ZLIB_B64 = (
    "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"
)
_VORBIS_LOW_Q_CACHE: dict[int, tuple[bytes, int, int]] | None = None


def _low_q_vorbis_setups() -> dict[int, tuple[bytes, int, int]]:
    global _VORBIS_LOW_Q_CACHE
    if _VORBIS_LOW_Q_CACHE is None:
        raw = zlib.decompress(base64.b64decode(_VORBIS_LOW_Q_SETUPS_ZLIB_B64))
        table: dict[int, tuple[bytes, int, int]] = {}
        pos = 0
        while pos + 10 <= len(raw):
            crc, short, long_, size = struct.unpack_from("<IHHH", raw, pos)
            pos += 10
            table[crc] = (raw[pos : pos + size], short, long_)
            pos += size
        _VORBIS_LOW_Q_CACHE = table
    return _VORBIS_LOW_Q_CACHE


def _vorbis_setup(crc: int) -> tuple[bytes, int, int, list[int]]:
    """The setup header FMOD's CRC32 names, made by libsndfile's encoder (or precomputed for qualities 1..9)"""
    if crc in _VORBIS_SETUPS:
        return _VORBIS_SETUPS[crc]
    from fsb5.vorbis_headers import lookup

    if crc not in lookup:
        raise ValueError(f"an unknown Vorbis setup, CRC32 {crc}")
    quality, channels, rate = lookup[crc]
    # fsb5's mapping of FMOD's quality (1 to 100) to libvorbisenc's; libsndfile's compression level is 1 minus that
    vq = -0.1 + 1.1 * (quality - 1) / 99
    if vq < 0.0:
        entry = _low_q_vorbis_setups().get(crc)
        if entry is None:
            raise ValueError(f"Vorbis quality {vq:.2f} (CRC32 {crc}), which libsndfile can't encode")
        setup, short, long_ = entry
        if (zlib.crc32(setup) & 0xFFFFFFFF) != crc:
            raise ValueError(f"precomputed Vorbis setup CRC mismatch for CRC32 {crc}")
        _VORBIS_SETUPS[crc] = (setup, short, long_, _vorbis_modes(setup, channels))
        return _VORBIS_SETUPS[crc]
    if vq > 1.0:
        raise ValueError(f"Vorbis quality {vq:.2f}, which libsndfile can't encode")
    import soundfile

    buf = io.BytesIO()
    soundfile.write(buf, np.zeros((2048, channels), np.float32), rate, format="OGG", subtype="VORBIS", compression_level=1.0 - vq)
    packets = _ogg_packets(buf.getvalue())
    if len(packets) < 3 or zlib.crc32(packets[2]) != crc:
        raise ValueError(f"libsndfile's Vorbis setup isn't the one FMOD used, CRC32 {crc}")
    blocks = packets[0][28]
    _VORBIS_SETUPS[crc] = (packets[2], 1 << (blocks & 15), 1 << (blocks >> 4), _vorbis_modes(packets[2], channels))
    return _VORBIS_SETUPS[crc]


def rebuild_vorbis(sample: Any) -> bytes:
    """An FSB5 Vorbis subsound as an Ogg Vorbis stream, without libvorbis (see above). The last page's granule position
    is the sample's own length, so a decoder ends the stream exactly there"""
    vorbis_data = sample.metadata.get(fsb5.MetadataChunkType.VORBISDATA)
    if vorbis_data is None:
        raise ValueError("no Vorbis setup named")
    setup, short, long_, modes = _vorbis_setup(vorbis_data.crc32)
    channels, rate = int(sample.channels), int(sample.frequency)
    ident = b"\x01vorbis" + struct.pack("<IBIiii", 0, channels, rate, 0, 0, 0)
    ident += bytes([(short.bit_length() - 1) | ((long_.bit_length() - 1) << 4), 1])
    vendor = b"LibreCorsa port_ac_bank"
    comment = b"\x03vorbis" + struct.pack("<I", len(vendor)) + vendor + struct.pack("<I", 0) + b"\x01"

    # The audio packets (each after its 16-bit length) and the granule position each ends on
    data = bytes(sample.data)
    mode_bits = (len(modes) - 1).bit_length()
    packets: list[tuple[bytes, int]] = []
    pos, granule, previous = 0, 0, 0
    while pos + 2 <= len(data):
        size = struct.unpack_from("<H", data, pos)[0]
        pos += 2
        if size == 0 or pos + size > len(data):
            break
        packet = data[pos : pos + size]
        pos += size
        mode = (packet[0] >> 1) & ((1 << mode_bits) - 1)
        # A packet that isn't audio ends the stream: a few banks hold other bytes after a sample's last good packet
        if packet[0] & 1 or mode >= len(modes):
            break
        block = long_ if modes[mode] else short
        granule = granule + (block + previous) // 4 if previous else 0
        previous = block
        packets.append((packet, granule))
    if not packets:
        raise ValueError("no audio packets")
    total = int(sample.samples)
    if 0 < total < packets[-1][1]:
        packets[-1] = (packets[-1][0], total)

    out = bytearray()
    sequence = 0

    def page(lacing: list[int], body: bytes, granule: int, flags: int) -> None:
        nonlocal sequence
        header = bytearray(b"OggS" + bytes([0, flags]) + struct.pack("<qIII", granule, 1, sequence, 0) + bytes([len(lacing)]) + bytes(lacing))
        header[22:26] = struct.pack("<I", _ogg_crc(bytes(header) + body))
        out.extend(header)
        out.extend(body)
        sequence += 1

    def lace(n: int) -> list[int]:
        return [255] * (n // 255) + [n % 255]

    page(lace(len(ident)), ident, 0, 2)
    page(lace(len(comment)) + lace(len(setup)), comment + setup, 0, 0)
    lacing: list[int] = []
    body = bytearray()
    last, continued = -1, 0
    for packet, granule in packets:
        segments = lace(len(packet))
        if lacing and (len(lacing) + len(segments) > 255 or len(body) + len(packet) > 8192):
            page(lacing, bytes(body), last, continued)
            lacing, body, continued = [], bytearray(), 0
        # A packet longer than a page's 255 segments goes on over the next page
        while len(segments) > 255:
            page(segments[:255], packet[: 255 * 255], -1, continued)
            packet, segments, continued = packet[255 * 255 :], segments[255:], 1
        lacing += segments
        body += packet
        last = granule
    page(lacing, bytes(body), last, continued | 4)
    return bytes(out)


_WAVE_SUBFORMAT_PCM = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
_WAVE_SUBFORMAT_IEEE_FLOAT = b"\x03\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"


def _parse_wav_chunks(rebuilt: bytes) -> tuple[bytes | None, bytes | None]:
    """Extract the first `fmt ` and `data` chunk payloads from a RIFF/WAVE buffer."""
    if len(rebuilt) < 12 or rebuilt[:4] != b"RIFF" or rebuilt[8:12] != b"WAVE":
        return None, None
    fmt_chunk: bytes | None = None
    data_chunk: bytes | None = None
    pos = 12
    while pos + 8 <= len(rebuilt):
        cid = rebuilt[pos : pos + 4]
        csize = struct.unpack_from("<I", rebuilt, pos + 4)[0]
        cdata = rebuilt[pos + 8 : pos + 8 + csize]
        if cid == b"fmt " and fmt_chunk is None:
            fmt_chunk = cdata
        elif cid == b"data" and data_chunk is None:
            data_chunk = cdata
        pos += 8 + csize + (csize & 1)
    return fmt_chunk, data_chunk


def _decode_pcm_bytes(pcm_bytes: bytes, audio_format: int, bits_per_sample: int, sample_name: str) -> np.ndarray:
    """Decode uncompressed PCM or IEEE float WAV sample bytes into 1D float32 normalized to [-1, 1]."""
    if audio_format == 1:
        if bits_per_sample == 8:
            return (np.frombuffer(pcm_bytes, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
        if bits_per_sample == 16:
            n = len(pcm_bytes) // 2
            return np.frombuffer(pcm_bytes[: n * 2], dtype="<i2").astype(np.float32) / 32768.0
        if bits_per_sample == 24:
            n = len(pcm_bytes) // 3
            if n == 0:
                return np.zeros(0, dtype=np.float32)
            b = np.frombuffer(pcm_bytes[: n * 3], dtype=np.uint8).reshape(-1, 3)
            i32 = b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8) | (b[:, 2].astype(np.int32) << 16)
            i32 = np.where(i32 >= 0x800000, i32 - 0x1000000, i32)
            return i32.astype(np.float32) / 8388608.0
        if bits_per_sample == 32:
            n = len(pcm_bytes) // 4
            return np.frombuffer(pcm_bytes[: n * 4], dtype="<i4").astype(np.float32) / 2147483648.0
    elif audio_format == 3:
        if bits_per_sample == 32:
            n = len(pcm_bytes) // 4
            return np.frombuffer(pcm_bytes[: n * 4], dtype="<f4").copy()
        if bits_per_sample == 64:
            n = len(pcm_bytes) // 8
            return np.frombuffer(pcm_bytes[: n * 8], dtype="<f8").astype(np.float32)
    raise ValueError(f"Unsupported WAV format {audio_format} ({bits_per_sample}-bit) for {sample_name}")


def decode_sample(
    fsb: fsb5.FSB5, sample: Any, target_sr: int = RATE, ffmpeg: str | None = FFMPEG_DEFAULT, raw_pcm16: bool = False
) -> tuple[np.ndarray, int]:
    """Decode a single FSB5 subsound (PCM WAV, FADPCM, or rebuilt Ogg Vorbis) to float32 (frames, channels) at target_sr.

    raw_pcm16 reads a PCM16 subsound's own bytes (frames x channels x 2) instead of fsb5's rebuilt WAV, whose data
    chunk holds only frames x 2 bytes: half of a stereo sample (opt-in per car, `rawPcm16`). With no ffmpeg (None), a
    Vorbis subsound is rebuilt and decoded by the built-in codec."""
    ch = int(sample.channels)
    sr = int(sample.frequency)
    mode = int(fsb.header.mode)
    if mode == FSB5_FADPCM:
        x = decode_fadpcm(bytes(sample.data), ch, int(sample.samples))
        if sr != target_sr and len(x) > 0:
            g = np.gcd(sr, target_sr)
            x = signal.resample_poly(x, target_sr // g, sr // g, axis=0).astype(np.float32)
        return x, target_sr
    if raw_pcm16 and mode == 2:  # FSB5 PCM16
        pcm_bytes = bytes(sample.data)[: int(sample.samples) * ch * 2]
        arr = _decode_pcm_bytes(pcm_bytes, 1, 16, sample.name)
        frames = len(arr) // ch
        x = arr[: frames * ch].reshape(frames, ch)
        if sr != target_sr and len(x) > 0:
            g = np.gcd(sr, target_sr)
            x = signal.resample_poly(x, target_sr // g, sr // g, axis=0).astype(np.float32)
            sr = target_sr
        return x, sr
    if ffmpeg is None and mode == 15:  # FSB5 Vorbis, the built-in codec
        rebuilt = rebuild_vorbis(sample)
    else:
        try:
            rebuilt = bytes(fsb.rebuild_sample(sample))
        except NotImplementedError:
            if mode == 3:  # FSB5 PCM24 (not marked is_pcm in fsb5==1.0)
                pcm_bytes = bytes(sample.data)[: int(sample.samples) * ch * 3]
                arr = _decode_pcm_bytes(pcm_bytes, 1, 24, sample.name)
            elif mode == 5:  # FSB5 PCMFLOAT (not marked is_pcm in fsb5==1.0)
                pcm_bytes = bytes(sample.data)[: int(sample.samples) * ch * 4]
                arr = _decode_pcm_bytes(pcm_bytes, 3, 32, sample.name)
            else:
                raise
            frames = len(arr) // ch
            x = arr[: frames * ch].reshape(frames, ch)
            if sr != target_sr and len(x) > 0:
                g = np.gcd(sr, target_sr)
                x = signal.resample_poly(x, target_sr // g, sr // g, axis=0).astype(np.float32)
                sr = target_sr
            return x, sr

    if rebuilt[:4] == b"OggS" and ffmpeg is None:
        import soundfile

        x, sr = soundfile.read(io.BytesIO(rebuilt), dtype="float32", always_2d=True)
        if sr != target_sr and len(x) > 0:
            g = np.gcd(sr, target_sr)
            x = signal.resample_poly(x, target_sr // g, sr // g, axis=0).astype(np.float32)
        return x, target_sr

    if rebuilt[:4] == b"OggS":
        proc = subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                "pipe:0",
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ar",
                str(target_sr),
                "-ac",
                str(ch),
                "pipe:1",
            ],
            input=rebuilt,
            capture_output=True,
            check=True,
        )
        arr = np.frombuffer(proc.stdout, dtype="<f4").copy()
        frames = len(arr) // ch
        return arr[: frames * ch].reshape(frames, ch), target_sr

    fmt_chunk, pcm_bytes = _parse_wav_chunks(rebuilt)
    if fmt_chunk is None or len(fmt_chunk) < 16:
        raise ValueError(f"Rebuilt WAV for {sample.name} missing fmt chunk")
    if pcm_bytes is None:
        raise ValueError(f"Rebuilt WAV for {sample.name} missing data chunk")
    audio_format = struct.unpack_from("<H", fmt_chunk, 0)[0]
    bits_per_sample = struct.unpack_from("<H", fmt_chunk, 14)[0]
    if audio_format == 0xFFFE:
        if len(fmt_chunk) < 40:
            raise ValueError(f"Rebuilt extensible WAV for {sample.name} has truncated fmt chunk")
        subformat = fmt_chunk[24:40]
        if subformat == _WAVE_SUBFORMAT_PCM:
            audio_format = 1
        elif subformat == _WAVE_SUBFORMAT_IEEE_FLOAT:
            audio_format = 3
        else:
            raise ValueError(f"Unsupported extensible WAV subformat for {sample.name}")
    arr = _decode_pcm_bytes(pcm_bytes, audio_format, bits_per_sample, sample.name)
    frames = len(arr) // ch
    x = arr[: frames * ch].reshape(frames, ch)
    if sr != target_sr and len(x) > 0:
        g = np.gcd(sr, target_sr)
        x = signal.resample_poly(x, target_sr // g, sr // g, axis=0).astype(np.float32)
        sr = target_sr
    return x, sr


def list_bank_samples(bank_path: str | Path) -> list[dict[str, Any]]:
    """List all subsounds across all FSB5 containers in a .bank file."""
    items, _ = load_fsbs_from_bank(bank_path)
    return sample_list(items)


def sample_list(items: list[tuple[fsb5.FSB5, Any]]) -> list[dict[str, Any]]:
    """list_bank_samples' list for a bank's subsounds already read"""
    meta_list: list[dict[str, Any]] = []
    for idx, (fsb, s) in enumerate(items):
        sr = int(s.frequency)
        frames = int(s.samples)
        meta_list.append(
            {
                "index": idx,
                "name": s.name,
                "rate": sr,
                "channels": int(s.channels),
                "frames": frames,
                "seconds": round(frames / max(1, sr), 3),
                "mode": int(fsb.header.mode),
            }
        )
    return meta_list


def inspect_fmod_pmlb(bank_path: str | Path) -> list[dict[str, Any]]:
    """Extract FMOD Studio PMLB parameter intervals and INST autopitch reference RPMs from RIFF chunks."""
    items, raw = load_fsbs_from_bank(bank_path)
    names = [s.name for _, s in items]

    pos = 0
    end = len(raw)
    riff_chunks: dict[str, list[tuple[int, bytes]]] = {}

    def walk(b: bytes, e: int) -> None:
        p = b
        while p + 8 <= e:
            cid = raw[p : p + 4].decode("latin1", errors="replace")
            sz = struct.unpack("<I", raw[p + 4 : p + 8])[0]
            if cid in ("RIFF", "LIST"):
                walk(p + 12, p + 8 + sz)
            else:
                riff_chunks.setdefault(cid, []).append((p, raw[p + 8 : p + 8 + sz]))
            p += 8 + sz + (sz & 1)

    walk(pos, end)

    # Newer banks link an interval to a waveform instrument (WAIB: its GUID, then the waveform's) and the waveform
    # resource (WAV , 30 bytes: its GUID, then the subsound index at byte 22). The waveform's GUID ends the WAIB: older
    # banks (their WAIB 36 bytes) put a u32 before it
    wav_index = {d[:16]: struct.unpack("<H", d[22:24])[0] for _, d in riff_chunks.get("WAV ", []) if len(d) >= 24}
    waib_sample = {d[:16]: wav_index.get(d[-16:]) for _, d in riff_chunks.get("WAIB", []) if len(d) >= 32}

    # Scan raw for each PMLB entry's instrument GUID
    results: list[dict[str, Any]] = []
    for p_off, p in riff_chunks.get("PMLB", []):
        if len(p) < 52:
            continue
        cnt = struct.unpack("<H", p[48:50])[0] >> 1
        stride = struct.unpack("<H", p[50:52])[0]
        if stride != 24 or 52 + cnt * 24 > len(p):
            continue
        entries = []
        for i in range(cnt):
            base = 52 + i * 24
            iguid = p[base : base + 16]
            # The instrument's place on the parameter: where it starts, then its length
            start, length = struct.unpack("<ff", p[base + 16 : base + 24])
            # Find instrument chunk containing iguid
            loc = 0
            root_rpm = 0.0
            wav_names: list[str] = []
            while True:
                idx = raw.find(iguid, loc)
                if idx < 0:
                    break
                loc = idx + 1
                if abs(idx - (p_off + 8 + base)) < 8:
                    continue
                # Check if inside an INST/LIST block
                window = raw[max(0, idx - 64) : min(len(raw), idx + 512)]
                pguid_pos = window.find(p[0:16])
                if pguid_pos >= 0 and pguid_pos + 20 <= len(window):
                    root_rpm = struct.unpack("<f", window[pguid_pos + 16 : pguid_pos + 20])[0]
                wpos = 0
                while True:
                    w = window.find(b"WAV ", wpos)
                    if w < 0 or w + 14 > len(window):
                        break
                    wpos = w + 4
                    wsz = struct.unpack("<I", window[w + 4 : w + 8])[0]
                    if wsz == 6:
                        sidx = struct.unpack("<H", window[w + 12 : w + 14])[0]
                        if sidx < len(names):
                            wav_names.append(f"{names[sidx]}#{sidx}")
            if not wav_names and waib_sample.get(iguid) is not None and waib_sample[iguid] < len(names):
                sidx = waib_sample[iguid]
                wav_names.append(f"{names[sidx]}#{sidx}")
            entries.append(
                {
                    "start": round(start, 1),
                    "end": round(start + length, 1),
                    "rootRpm": round(root_rpm, 1),
                    "samples": wav_names,
                }
            )
        if entries and entries[0]["end"] > 500:
            results.append({"pmlbGuid": p[0:4].hex(), "entries": entries})
    return results


# ---------------------------------------------------------------------------------------------------------------------
# An engine event as its bank plays it (`engineFromBank`), read from the tables of an FMOD Studio 1.x bank (format 0x50,
# what Assetto Corsa's sound projects build). An event mixes tracks (buses into its master track), each track's volume
# automated by the event's parameters (throttle, the cone angle). On the rpm parameter sheet each instrument covers
# [start, start + length), loops one recording from its start offset, pitched by autopitch (rate = rpm / root), and
# fades in and out by its own curves on rpm. Curves, maps and the curve shape were checked against the FMOD runtime
# playing the bank: pitch, start offset, fades and throttle gains agree within 0.2 dB
# ---------------------------------------------------------------------------------------------------------------------

# A curve segment with shape s runs y0 + (y1 - y0) * (e^(k u) - 1) / (e^k - 1), k = FMOD_SHAPE_K * s, over u = 0..1
# (measured: FMOD's throttle volume curves of shape -0.76 and +0.64 fit k = 6.95 s within 0.1 dB)
FMOD_SHAPE_K = 6.95
# An instrument's own volume counts twice: the FMOD runtime playing these banks turns each dB stored on an instrument into
# 2 dB of output (measured: 0, -2 and -6 dB stored give 0, -4 and -12 dB)
FMOD_INST_VOLUME_TIMES = 2.0
# Except an instrument with volume automation in an older bank (file version 55 or 56, against the others' 80), whose own
# volume counts once (measured on the McLaren MP4-13's, version 56: its four such instruments move 1 dB a stored dB, the
# others 2). No version between is measured
FMOD_OLD_BANK_VERSION = 70
# The FMOD runtime holds an object's volume automation at +10 dB, its fader's top: the curves on a track add in dB and
# their sum goes no higher (measured: the Oreca 07's outside engine tracks' throttle, cone-angle and distance curves add
# to +20 dB, and each track's level stays flat once their sum passes +10). Followed with a config's `volumeCap`
FMOD_VOLUME_CAP_DB = 10.0
# The part of a recording its loop is cut from: FMOD starts an instrument from its start offset each time the revs
# enter its range, so the opening seconds are what is heard most (a long recording's later stretches can sound apart)
BANK_LOOP_FROM_S = 3.0


def fmod_segment(u: float, shape: float) -> float:
    if abs(shape) < 1e-6:
        return u
    k = FMOD_SHAPE_K * shape
    return float(np.expm1(k * u) / np.expm1(k))


def fmod_curve(points: list[tuple[float, float, float]], x: float) -> float:
    """An automation curve's value at x: its points (x, y, shape of the segment after it), held flat past both ends"""
    if x <= points[0][0]:
        return points[0][1]
    for (x0, y0, s0), (x1, y1, _s1) in zip(points, points[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * fmod_segment((x - x0) / max(1e-9, x1 - x0), s0)
    return points[-1][1]


# An S-curve segment (a point of kind 1): two halves of the exponential shape, the second the first turned about the
# middle, k = FMOD_S_SHAPE_K * shape (fitted to the runtime's stock wind and tyre-rolling speed curves within 0.3 dB)
FMOD_S_SHAPE_K = 4.42


def fmod_curve_at(points: list[tuple[float, float, float]], kinds: list[int], x: float) -> float:
    """fmod_curve, with the segments whose first point is of kind 1 as S-curves"""
    if x <= points[0][0]:
        return points[0][1]
    for (x0, y0, s0), (x1, y1, _s1), kind in zip(points, points[1:], kinds):
        if x <= x1:
            u = (x - x0) / max(1e-9, x1 - x0)
            if kind == 1:
                k = FMOD_S_SHAPE_K * s0

                def half(v: float) -> float:
                    return v if abs(k) < 1e-6 else float(np.expm1(k * v) / np.expm1(k))

                f = 0.5 * half(2 * u) if u < 0.5 else 1.0 - 0.5 * half(2 - 2 * u)
            else:
                f = fmod_segment(u, s0)
            return y0 + (y1 - y0) * f
    return points[-1][1]


def fmod_map(points: list[tuple[float, float]], x: float) -> float:
    """A property's mapping (a fader's curve value to dB, an EQ's to Hz), linear between its points"""
    return float(np.interp(x, [p[0] for p in points], [p[1] for p in points]))


def _fmod_list(d: bytes, o: int) -> tuple[int, int, int]:
    """An FMOD list: a u16 count * 2 + 1, then the u16 item size when there are items. (count, size, first item)"""
    n = struct.unpack_from("<H", d, o)[0] >> 1
    return (n, struct.unpack_from("<H", d, o + 2)[0], o + 4) if n else (0, 0, o + 2)


def _fmod_guids(d: bytes, o: int) -> tuple[list[bytes], int]:
    n, size, o = _fmod_list(d, o)
    return [d[o + i * size : o + i * size + 16] for i in range(n)], o + n * size


def _effect_values(d: bytes) -> list[float]:
    """An effect's stored parameter values (PMEF: a u32 count, then per parameter its kind, u32 0 for a float or 1 for an
    int, and its value), in the DSP's parameter order. Stops at the first of another kind (a data parameter, a
    panner's), so a list may be shorter than the DSP's"""
    out: list[float] = []
    if len(d) < 4:
        return out
    for i in range(struct.unpack_from("<I", d, 0)[0]):
        o = 4 + 8 * i
        if o + 8 > len(d):
            break
        kind = struct.unpack_from("<I", d, o)[0]
        if kind not in (0, 1):
            break
        out.append(float(struct.unpack_from("<f" if kind == 0 else "<i", d, o + 4)[0]))
    return out


def _fmod_playlist(d: bytes) -> list[bytes]:
    """A multi instrument's playlist (PLST: two u32, then a list of instrument guid + weight): its instruments' guids"""
    guids, _ = _fmod_guids(d, 8)
    return guids


class FmodEventTables:
    """The tables an engine event is built from: events, parameters, tracks, instruments, automation, curves, maps.
    `eq3_parallel`: its 12 and 48 dB three-band EQs as the runtime's parallel bands (a car's `eq3Parallel`, `_effect_resp`)"""

    def __init__(self, bank_path: str | Path, volume_cap_db: float | None = None, eq3_parallel: bool = False) -> None:
        """`volume_cap_db`: the most an object's summed volume automation reaches (FMOD_VOLUME_CAP_DB with a config's
        `volumeCap`); None leaves the sum as it is"""
        self.volume_cap_db = volume_cap_db
        self.eq3_parallel = eq3_parallel
        self.raw = Path(bank_path).read_bytes()
        # What an instrument's stored volume counts for, by the file's version (FMT : file version, compatible version)
        self.old_bank = self.raw[8:16] == b"FEV FMT " and struct.unpack_from("<I", self.raw, 20)[0] < FMOD_OLD_BANK_VERSION
        self.event_paths: dict[bytes, str] = {}
        # Where each FSB5 container's recordings start in load_fsbs_from_bank's list (a WAV chunk names its container
        # and its index within it)
        counts = fsb5_container_counts(bank_path)
        self._counts = list(counts)
        self._first = [int(sum(counts[:i])) for i in range(len(counts))]
        guids_txt = guids_txt_for(bank_path)
        if guids_txt is not None:
            for line in guids_txt.read_text(encoding="latin1").splitlines():
                m = re.match(r"\{([0-9a-fA-F-]{36})\}\s+(event:\S+)", line.strip())
                if m:
                    self.event_paths[_uuid_bytes(m.group(1))] = m.group(2)
        self.params: dict[bytes, dict[str, Any]] = {}
        self.sheets: list[dict[str, Any]] = []
        self.insts: dict[bytes, dict[str, Any]] = {}
        self.wav_index: dict[bytes, int] = {}
        self.ctrls: dict[bytes, dict[str, Any]] = {}
        self.curves: dict[bytes, list[tuple[float, float, float]]] = {}
        self.curve_kinds: dict[bytes, list[int]] = {}
        self.maps: dict[bytes, list[tuple[float, float]]] = {}
        self.buses: dict[bytes, dict[str, Any]] = {}
        self.effects: dict[bytes, dict[str, Any]] = {}
        self.events: dict[bytes, dict[str, Any]] = {}
        # Event instruments (EVIT): the event each one plays inside its own (a nested event), by the instrument's guid
        self.nested: dict[bytes, bytes] = {}
        # Modulators (MODU): what follows the guid and the target, by guid
        self.mods: dict[bytes, bytes] = {}
        self._walk(0, len(self.raw), None)

    def inst_volume_db(self, inst: dict[str, Any]) -> float:
        """What an instrument's stored volume adds to its level (FMOD_INST_VOLUME_TIMES)"""
        once = self.old_bank and any(pr["prop"] == 0 and pr["ctrls"] for pr in inst["props"])
        return inst["volumeDb"] * (1.0 if once else FMOD_INST_VOLUME_TIMES)

    def _walk(self, p: int, end: int, parent: dict[str, Any] | None) -> None:
        raw = self.raw
        while p + 8 <= end:
            cid = raw[p : p + 4].decode("latin1")
            size = struct.unpack_from("<I", raw, p + 4)[0]
            if cid in ("RIFF", "LIST"):
                node: dict[str, Any] = {"type": raw[p + 8 : p + 12].decode("latin1"), "chunks": {}, "lists": []}
                if node["type"] != "SND ":
                    self._walk(p + 12, p + 8 + size, node)
                self._take(node)
                if parent is not None:
                    parent["lists"].append(node)
            elif parent is not None and cid != "SND ":
                parent["chunks"].setdefault(cid, []).append(raw[p + 8 : p + 8 + size])
            p += 8 + size + (size & 1)

    @staticmethod
    def _props(node: dict[str, Any]) -> list[dict[str, Any]]:
        """A PRPS list: per automated property, its id, its mapping and its automation (controller guids)"""
        out = []
        for pr in (n for n in node["lists"] if n["type"] == "PRPS"):
            for d in pr["chunks"].get("PROP", []):
                ctrls, o = _fmod_guids(d, 24)
                mods, _ = _fmod_guids(d, o)
                out.append({"prop": struct.unpack_from("<I", d, 0)[0], "map": d[8:24], "ctrls": ctrls, "mods": mods})
        return out

    def _take(self, node: dict[str, Any]) -> None:
        t, ch = node["type"], node["chunks"]
        if t == "WAVS":
            for d in ch.get("WAV ", []):
                # Its container (u16 at 18) and its index in that container (u16 at 22): a bank with its recordings in
                # two containers (PCM16 and Vorbis) numbers the second's from 0 again
                if len(d) < 24:
                    continue
                container = struct.unpack_from("<H", d, 18)[0]
                subsound = struct.unpack_from("<H", d, 22)[0]
                if container >= len(self._counts) or subsound >= self._counts[container]:
                    continue
                self.wav_index[d[:16]] = self._first[container] + subsound
        elif t == "PARM":
            d = ch["PRMB"][0]
            n = struct.unpack_from("<H", d, 21)[0]
            self.params[d[:16]] = {
                "name": d[23 : 23 + n].decode("latin1"),
                "min": struct.unpack_from("<f", d, 23 + n)[0],
                "max": struct.unpack_from("<f", d, 27 + n)[0],
            }
        elif t == "PMLO":
            d = ch["PMLB"][0]
            n, size, o = _fmod_list(d, 48)
            entries = [(d[o + i * size : o + i * size + 16],) + struct.unpack_from("<ff", d, o + i * size + 16) for i in range(n)]
            self.sheets.append({"param": d[16:32], "event": d[32:48], "entries": entries})
        elif t in ("WAIT", "MUIT"):
            d = ch["INST"][0]
            head = ch["WAIB" if t == "WAIT" else "MUIB"][0]
            self.insts[head[:16]] = {
                # The waveform's GUID ends the WAIB (32 bytes; 36 in older banks, a u32 before it)
                "wav": head[-16:] if t == "WAIT" else None,
                # A multi instrument plays one of its playlist's instruments each time it is triggered
                "playlist": _fmod_playlist(ch["PLST"][0]) if t == "MUIT" else [],
                "volumeDb": struct.unpack_from("<f", d, 16)[0],
                "pitch": struct.unpack_from("<f", d, 20)[0],
                # -1: loops until stopped; 0: plays once
                "loop": struct.unpack_from("<i", d, 24)[0],
                # The chance (%) that a trigger plays it
                "probability": struct.unpack_from("<f", d, 33)[0],
                "autopitchParam": d[53:69],
                "root": struct.unpack_from("<f", d, 69)[0],
                "bus": d[83:99],
                "startOffsetPct": struct.unpack_from("<f", d, 115)[0] if len(d) >= 119 else 0.0,
                "props": self._props(node),
            }
        elif t == "CTRS":
            for d in ch.get("CTRL", []):
                self.ctrls[d[:16]] = {"target": d[16:32], "param": d[32:48], "curve": d[48:64], "prop": struct.unpack_from("<I", d, 64)[0]}
        elif t == "MODS":
            for d in ch.get("MODU", []):
                self.mods[d[:16]] = d[32:]
        elif t == "CRVS":
            for d in ch.get("CURV", []):
                n, size, o = _fmod_list(d, 32)
                self.curves[d[:16]] = [struct.unpack_from("<fff", d, o + i * size) for i in range(n)]
                # Each point's segment kind: 0 the exponential shape, 1 an S-curve (fmod_curve_at)
                self.curve_kinds[d[:16]] = [struct.unpack_from("<I", d, o + i * size + 12)[0] for i in range(n)]
        elif t == "MPGS":
            for d in ch.get("MAP ", []):
                n, size, o = _fmod_list(d, 16)
                self.maps[d[:16]] = [struct.unpack_from("<ff", d, o + i * size) for i in range(n)]
        elif t in ("IBUS", "GBUS", "MBUS"):
            d, body = ch[t[0] + "BSB"][0], ch["BUS "][0]
            # The bus body: two lists (its effects), a u16, then its volume (dB)
            o, effects = 5, []
            for _ in range(2):
                listed, o = _fmod_guids(body, o)
                effects += listed
            self.buses[d[:16]] = {
                "out": d[18:34],
                "volumeDb": struct.unpack_from("<f", body, o + 2)[0],
                # Its pitch (semitones), stored after its volume: an event's master can transpose the whole event
                "pitchSt": struct.unpack_from("<f", body, o + 6)[0] if len(body) >= o + 10 else 0.0,
                "effects": effects,
                "props": self._props(node),
            }
        elif t in ("BEFF", "PEFF"):
            d = ch[t[0] + "EFB"][0]
            self.effects[d[:16]] = {"dsp": struct.unpack_from("<I", d, 20)[0], "props": self._props(node),
                                    "values": _effect_values(ch.get("PMEF", [b""])[0])}
        elif t == "EVNT":
            d = ch["EVTB"][0]
            params, _ = _fmod_guids(d, 93)
            self.events[d[:16]] = {"master": d[64:80], "params": params}
        elif t == "EVIT" and ch.get("EVIB"):
            d = ch["EVIB"][0]
            if len(d) >= 32:
                self.nested[d[:16]] = d[16:32]

    def event(self, name: str) -> bytes:
        """An event's guid by the end of its path ("engine_int"), from the GUIDs.txt beside the bank"""
        found = [g for g, path in self.event_paths.items() if path.rsplit("/", 1)[-1] == name and g in self.events]
        if len(found) != 1:
            raise ValueError(f"{len(found)} events named {name!r} in the bank's GUIDs.txt")
        return found[0]

    def param_name(self, guid: bytes) -> str:
        return self.params[guid]["name"] if guid in self.params else "?"

    def volume_db(
        self, obj: dict[str, Any], values: dict[str, float], vary: str | None = None, capped: bool = True
    ) -> float:
        """A track's or instrument's volume (prop 0, dB) at these parameter values: its automation curves, each mapped to
        dB and summed (held at `volume_cap_db`), replace its own volume. `vary`: only the curves on that parameter (the
        rest held at 0 dB, the sum uncapped); `capped` False: the whole sum, uncapped"""
        auto = [pr for pr in obj["props"] if pr["prop"] == 0 and pr["ctrls"]]
        if not auto:
            return 0.0 if vary else obj.get("volumeDb", 0.0)
        db = 0.0
        for pr in auto:
            for c in pr["ctrls"]:
                ct = self.ctrls[c]
                pname = self.param_name(ct["param"])
                if vary is not None and pname != vary:
                    continue
                if pname not in values:
                    raise ValueError(f"a volume curve on parameter {pname!r}, which the config does not set")
                db += fmod_map(self.maps[pr["map"]], fmod_curve(self.curves[ct["curve"]], values[pname]))
        return min(db, self.volume_cap_db) if self.volume_cap_db is not None and vary is None and capped else db

    def fade(self, inst: dict[str, Any], param: str, x: float) -> float:
        """An instrument's fade-in and fade-out (prop 4: a gain, 0..1) at this value of its sheet's parameter"""
        g = 1.0
        for pr in inst["props"]:
            if pr["prop"] != 4:
                continue
            for c in pr["ctrls"]:
                ct = self.ctrls[c]
                if self.param_name(ct["param"]) != param:
                    raise ValueError(f"an instrument fade on {self.param_name(ct['param'])!r}, not on its sheet's {param!r}")
                g *= fmod_map(self.maps[pr["map"]], fmod_curve(self.curves[ct["curve"]], x))
        return g

    def fade_breaks(self, inst: dict[str, Any]) -> list[tuple[float, float, float]]:
        """Every point of an instrument's fade curves"""
        return [p for pr in inst["props"] if pr["prop"] == 4 for c in pr["ctrls"] for p in self.curves[self.ctrls[c]["curve"]]]


def _uuid_bytes(text: str) -> bytes:
    import uuid

    return uuid.UUID(text).bytes_le


def _curve_grid(lo: float, hi: float, points: list[tuple[float, float, float]]) -> list[float]:
    """Where to sample curves on [lo, hi]: both ends, every point, and steps along each bent segment (finer the more it
    bends) so that a linear table follows the curve within 1 % of full gain"""
    xs = {lo, hi}
    for (x0, _y0, s0), (x1, _y1, _s1) in zip(points, points[1:]):
        n = 1 if abs(s0) < 1e-6 else int(np.ceil(4 + 16 * abs(s0)))
        xs.update(float(v) for v in np.linspace(x0, x1, n + 1))
    xs.update(p[0] for p in points)
    return sorted(x for x in xs if lo <= x <= hi)


def bank_engine_view(tables: FmodEventTables, event: str, fixed: dict[str, float]) -> dict[str, Any]:
    """One view's engine (an engine_int or engine_ext event) as the bank mixes it, with the parameters other than rpm
    and throttle held at `fixed` (the cone angle a view is heard from). Per layer ("on": the tracks the throttle opens,
    "off": the ones it closes): the throttle's gain on it, and its recordings, each with its root (the rpm at which it
    plays at its own pitch) and its gain over rpm: the fades, the instrument's and track's volume at `fixed` and the
    event's master volume. Tracks `fixed` silences are left out. One recording played by several instruments of a layer
    is one loop: instruments with the same range and start offset play in step (their gains add), the others add as
    unrelated sounds (in power)"""
    ev_guid = tables.event(event)
    ev = tables.events[ev_guid]
    master = tables.buses[ev["master"]]
    master_db = master["volumeDb"]
    for pr in master["props"]:
        if pr["prop"] == 0 and pr["ctrls"]:
            raise ValueError(f"{event}: its master volume is automated, which this port does not follow")
    # The master's effects (a panner, a distance filter, an EQ or low-pass) are not applied: report what their automation
    # on the held parameters sets them to, so a view held where one closes (engine_ext's cone-angle low-pass, ~5.4 kHz at
    # 180 degrees, open at 30 and below) is seen
    effects_note = []
    for fx_guid in master["effects"]:
        fx = tables.effects.get(fx_guid)
        for pr in fx["props"] if fx else []:
            for c in pr["ctrls"]:
                pname = tables.param_name(tables.ctrls[c]["param"])
                if pname in fixed:
                    value = fmod_map(tables.maps[pr["map"]], fmod_curve(tables.curves[tables.ctrls[c]["curve"]], fixed[pname]))
                    effects_note.append(f"DSP type {fx['dsp']} parameter {pr['prop'] - 1000 if pr['prop'] >= 1000 else pr['prop']} = {value:g} at {pname} {fixed[pname]:g}")
    sheets = [s for s in tables.sheets if s["event"] == ev_guid and s["entries"]]
    if len(sheets) != 1 or tables.param_name(sheets[0]["param"]) != "rpms":
        raise ValueError(f"{event}: instruments on sheets other than one 'rpms' sheet")
    rpm_param = tables.params[sheets[0]["param"]]
    rpm_max = rpm_param["max"]
    # Tracks: the throttle's part of each volume and the rest (at `fixed`); on or off by which end of the pedal is louder
    tracks: dict[bytes, dict[str, Any]] = {}
    for g, bus in tables.buses.items():
        if bus["out"] != ev["master"]:
            continue
        def raw(t: float, bus: dict[str, Any] = bus) -> float:
            return tables.volume_db(bus, {"throttle": t, **fixed}, vary="throttle")

        # The rest: the curves on the other parameters, at `fixed` (what the whole sum adds to the throttle's part)
        static_db = tables.volume_db(bus, {"throttle": 0.0, **fixed}, capped=False) - raw(0.0)

        def at(t: float, raw: Callable[[float], float] = raw, rest: float = static_db) -> float:
            # (With a cap, the throttle's part is what the capped sum leaves it)
            cap = tables.volume_cap_db
            return raw(t) if cap is None else min(cap, raw(t) + rest) - rest

        if abs(at(1.0) - at(0.0)) < 1.0:
            raise ValueError(f"{event}: a track the throttle does not open or close")
        tracks[g] = {"layer": "on" if at(1.0) > at(0.0) else "off", "throttleDb": at, "staticDb": static_db, "bus": bus}
    layers: dict[str, dict[str, Any]] = {"on": {"recordings": {}, "throttle": None}, "off": {"recordings": {}, "throttle": None}}
    silent: list[str] = []
    for inst_guid, start, length in sheets[0]["entries"]:
        inst = tables.insts.get(inst_guid)
        if inst is None or inst["wav"] is None:
            raise ValueError(f"{event}: an instrument on the rpm sheet that is no single recording (a multi instrument)")
        if tables.param_name(inst["autopitchParam"]) != "rpms" or inst["root"] <= 0:
            raise ValueError(f"{event}: an instrument without autopitch on rpm")
        if abs(inst["pitch"]) > 1e-6:
            raise ValueError(f"{event}: an instrument with a pitch offset")
        track = tracks.get(inst["bus"])
        if track is None:
            raise ValueError(f"{event}: an instrument on a bus that is no track of the event")
        level_db = track["staticDb"] + tables.inst_volume_db(inst) + master_db
        if level_db < -60:
            silent.append(f"{tables.wav_index[inst['wav']]}@{start:.0f}")
            continue
        layer = layers[track["layer"]]
        # One throttle curve per layer: the player has one on-load and one overrun gain
        curve = [round(track["throttleDb"](t), 3) for t in np.linspace(0, 1, 41)]
        if layer["throttle"] is None:
            layer["throttle"] = (curve, track["throttleDb"])
        elif layer["throttle"][0] != curve:
            raise ValueError(f"{event}: two {track['layer']} tracks with different throttle curves")
        sample = tables.wav_index[inst["wav"]]
        rec = layer["recordings"].setdefault((sample, round(inst["root"], 1)), {"sample": sample, "root": inst["root"], "instances": []})
        rec["instances"].append({"start": start, "end": start + length, "offset": inst["startOffsetPct"], "levelDb": level_db, "inst": inst})
    out: dict[str, Any] = {"masterDb": master_db, "silent": silent, "layers": {}, "effectsNotApplied": effects_note}
    for name, layer in layers.items():
        if layer["throttle"] is None:
            raise ValueError(f"{event}: no {name} track at {fixed}")
        at = layer["throttle"][1]
        ts = _curve_grid(0.0, 1.0, [p for tr in tracks.values() if tr["layer"] == name for p in _throttle_points(tables, tr["bus"])])
        # A fader at its floor (-80 dB) is silence: 0, so the player stops the layer's loops instead of running them
        throttle_gain = [(t, 0.0 if at(t) <= -79.9 else 10 ** (at(t) / 20)) for t in ts]
        recordings = []
        for rec in layer["recordings"].values():
            xs: set[float] = set()
            for inst in rec["instances"]:
                # A range that runs to the parameter's end (stored as 20000.0005 for 20000) is open there
                if inst["end"] >= rpm_max - 0.01:
                    inst["end"] = float("inf")
                lo, hi = inst["start"], min(inst["end"], rpm_max)
                xs.update(_curve_grid(lo, hi, tables.fade_breaks(inst["inst"]) or [(lo, 0, 0), (hi, 0, 0)]))
                # Silent outside its range: a step where the range ends on a sounding instrument
                if lo > rpm_param["min"]:
                    xs.add(lo - 0.5)
                if hi < rpm_max:
                    xs.add(hi + 0.5)
                    xs.add(hi - 0.5)

            def gain(x: float, rec: dict[str, Any] = rec) -> float:
                groups: dict[tuple[float, float, float], float] = {}
                for inst in rec["instances"]:
                    if inst["start"] <= x < inst["end"]:
                        k = (inst["start"], inst["end"], inst["offset"])
                        groups[k] = groups.get(k, 0.0) + 10 ** (inst["levelDb"] / 20) * tables.fade(inst["inst"], "rpms", x)
                return float(np.sqrt(sum(v * v for v in groups.values())))

            table = [(x, gain(x)) for x in sorted(xs)]
            # Only the points that shape it: drop runs of zeros inside, keep their edges
            kept = [p for i, p in enumerate(table) if p[1] > 1e-6 or (i > 0 and table[i - 1][1] > 1e-6) or (i + 1 < len(table) and table[i + 1][1] > 1e-6)]
            recordings.append({
                "sample": rec["sample"], "root": rec["root"], "gain": kept, "instances": len(rec["instances"]),
                "offsetPct": min(inst["offset"] for inst in rec["instances"]),
            })
        recordings.sort(key=lambda r: r["root"])
        roots = [round(r["root"]) for r in recordings]
        if len(set(roots)) != len(roots):
            raise ValueError(f"{event} {name}: two recordings share a root rpm (the player keys loops by it)")
        out["layers"][name] = {"throttleGain": throttle_gain, "recordings": recordings}
    return out


def _throttle_points(tables: FmodEventTables, bus: dict[str, Any]) -> list[tuple[float, float, float]]:
    return [
        p
        for pr in bus["props"]
        if pr["prop"] == 0
        for c in pr["ctrls"]
        if tables.param_name(tables.ctrls[c]["param"]) == "throttle"
        for p in tables.curves[tables.ctrls[c]["curve"]]
    ]


def rms(x: np.ndarray) -> float:
    if len(x) == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))


def is_effectively_mono(x: np.ndarray, threshold: float = 0.03) -> bool:
    if x.ndim == 1 or x.shape[1] < 2:
        return True
    diff_rms = rms(x[:, 0] - x[:, 1])
    sig_rms = max(1e-6, rms(x))
    return diff_rms < threshold * sig_rms


def ensure_2d(x: np.ndarray) -> np.ndarray:
    if x.ndim == 1:
        return x[:, None]
    return x


def pitch_resample(
    x: np.ndarray, anchor_rpm: float, root_rpm: float, ratio_range: tuple[float, float] = (0.58, 1.65)
) -> np.ndarray:
    """
    Resample audio captured at root_rpm so that playing it at 1.0x corresponds to anchor_rpm.
    When LoopGrid plays at rate = rpm / anchor_rpm, the resulting pitch is rpm / root_rpm.
    """
    if root_rpm <= 0 or anchor_rpm <= 0 or abs(anchor_rpm - root_rpm) / root_rpm < 0.005:
        return x
    # Clamp extreme pitch shifts during offline bake to [0.58, 1.65] so formants stay natural, unless the car's config
    # widens it (`resampleRange`: a bank whose FMOD autopitch roots sit far from where it plays a recording)
    ratio = float(np.clip(anchor_rpm / root_rpm, ratio_range[0], ratio_range[1]))
    new_len = max(64, int(round(len(x) / ratio)))
    old_idx = np.linspace(0.0, len(x) - 1, new_len, dtype=np.float64)
    i0 = np.floor(old_idx).astype(np.int64)
    i1 = np.minimum(i0 + 1, len(x) - 1)
    frac = (old_idx - i0)[:, None].astype(np.float32)
    return (x[i0] * (1.0 - frac) + x[i1] * frac).astype(np.float32)


def biquad_coeffs(stage: dict[str, Any], sr: int = RATE) -> tuple[np.ndarray, np.ndarray]:
    """
    One EQ stage as biquad coefficients, by the Audio EQ Cookbook formulas Web Audio's BiquadFilterNode uses:
    {"type": "lowshelf" | "highshelf", "hz", "db"} (shelf slope 1) or {"type": "peaking", "hz", "db"} with "q" or
    "octaves" (an FMOD ParamEQ's bandwidth)
    """
    kind = stage["type"]
    w0 = 2.0 * np.pi * float(stage["hz"]) / sr
    cw, sw = np.cos(w0), np.sin(w0)
    a = 10.0 ** (float(stage["db"]) / 40.0)
    if kind == "peaking":
        if "octaves" in stage:
            alpha = sw * np.sinh(np.log(2.0) / 2.0 * float(stage["octaves"]) * w0 / sw)
        else:
            alpha = sw / (2.0 * float(stage.get("q", 1.0)))
        b = [1 + alpha * a, -2 * cw, 1 - alpha * a]
        den = [1 + alpha / a, -2 * cw, 1 - alpha / a]
    elif kind in ("lowshelf", "highshelf"):
        alpha = sw / 2.0 * np.sqrt(2.0)
        k = 2.0 * np.sqrt(a) * alpha
        if kind == "lowshelf":
            b = [a * ((a + 1) - (a - 1) * cw + k), 2 * a * ((a - 1) - (a + 1) * cw), a * ((a + 1) - (a - 1) * cw - k)]
            den = [(a + 1) + (a - 1) * cw + k, -2 * ((a - 1) + (a + 1) * cw), (a + 1) + (a - 1) * cw - k]
        else:
            b = [a * ((a + 1) + (a - 1) * cw + k), -2 * a * ((a - 1) + (a + 1) * cw), a * ((a + 1) + (a - 1) * cw - k)]
            den = [(a + 1) - (a - 1) * cw + k, 2 * ((a - 1) - (a + 1) * cw), (a + 1) - (a - 1) * cw - k]
    else:
        raise ValueError(f"Unknown EQ stage type '{kind}'")
    return np.array(b) / den[0], np.array(den) / den[0]


def apply_eq(x: np.ndarray, stages: list[dict[str, Any]], sr: int = RATE) -> np.ndarray:
    """Runs a recording through EQ stages in order (`viewEq`: the EQ an FMOD event's mixer puts on one view)."""
    y = ensure_2d(x).astype(np.float64)
    for stage in stages:
        b, a = biquad_coeffs(stage, sr)
        y = signal.lfilter(b, a, y, axis=0)
    return y.astype(np.float32)


def pick_steady_window(x: np.ndarray, need_frames: int) -> np.ndarray:
    """
    Select the steadiest window of length need_frames from x, avoiding start/end fade-ins or transients.
    If x is shorter than need_frames, crossfade-tile the steadiest inner region of x until >= need_frames.
    """
    x = ensure_2d(x)
    n = len(x)
    if n >= need_frames:
        # Trim 8% off start and end when enough margin exists
        margin = min(int(n * 0.08), (n - need_frames) // 2)
        avail_start = margin
        avail_end = n - margin - need_frames
        if avail_end <= avail_start:
            return x[avail_start : avail_start + need_frames].copy()
        step = max(1, (avail_end - avail_start) // 24)
        best_score = float("inf")
        best_pos = avail_start
        for pos in range(avail_start, avail_end + 1, step):
            seg = x[pos : pos + need_frames]
            seg_rms = rms(seg)
            if seg_rms < 1e-4:
                continue
            # Divide into 8 sub-blocks to measure amplitude steadiness and crest factor
            blocks = np.array_split(seg, 8, axis=0)
            b_rms = np.array([rms(b) for b in blocks])
            steadiness = float(np.std(b_rms) / (np.mean(b_rms) + 1e-6))
            crest = float(np.max(np.abs(seg)) / (seg_rms + 1e-6))
            score = steadiness * 3.0 + crest * 0.08
            if score < best_score:
                best_score = score
                best_pos = pos
        return x[best_pos : best_pos + need_frames].copy()

    # Sample is shorter than need_frames: take its middle 84% and crossfade-tile seamlessly
    trim = int(n * 0.08) if n > int(0.4 * RATE) else 0
    core = x[trim : n - trim].copy() if n - 2 * trim > 2048 else x.copy()
    xf = min(int(0.12 * RATE), len(core) // 4)
    t = np.linspace(0.0, 1.0, xf, dtype=np.float32)[:, None]
    out = core.copy()
    while len(out) < need_frames:
        head = out[:-xf]
        cross = out[-xf:] * np.cos(t * np.pi * 0.5) + core[:xf] * np.sin(t * np.pi * 0.5)
        tail = core[xf:]
        out = np.vstack([head, cross, tail])
    return out[:need_frames].copy()


def make_seamless_loop(raw_x: np.ndarray, loop_s: float = LOOP_S, xfade_s: float = XFADE_S, sr: int = RATE) -> np.ndarray:
    """
    Create a click-free loop of loop_s seconds with equal-power crossfade and phase-aligned zero-crossing wrap.
    """
    loop_n = int(round(loop_s * sr))
    xf_n = int(round(xfade_s * sr))
    search_n = min(1024, xf_n // 4)
    need_n = loop_n + xf_n + search_n
    y = pick_steady_window(raw_x, need_n)

    # Find lag offset delta in [0, search_n) that maximizes correlation between y[loop_n+delta:] and y[:xf_n]
    mono = y.mean(axis=1)
    corr_len = min(2048, xf_n)
    ref = mono[:corr_len] - np.mean(mono[:corr_len])
    ref_norm = float(np.linalg.norm(ref)) + 1e-8
    best_delta = 0
    best_corr = -2.0
    for d in range(0, search_n, 4):
        cand = mono[loop_n + d : loop_n + d + corr_len]
        cand_c = cand - np.mean(cand)
        c = float(np.dot(ref, cand_c)) / (ref_norm * (float(np.linalg.norm(cand_c)) + 1e-8))
        if c > best_corr:
            best_corr = c
            best_delta = d

    cut = loop_n + best_delta
    z = y[best_delta : best_delta + loop_n].copy()
    tail = y[cut : cut + xf_n]
    head = z[:xf_n].copy()
    t = np.linspace(0.0, 1.0, xf_n, dtype=np.float32)[:, None]
    g_out, g_in = np.cos(t * np.pi * 0.5), np.sin(t * np.pi * 0.5)
    # Equal-power weights keep the level of two unrelated signals, but the tail and head were just lined up to be in
    # phase: partly the same steady tone, they swelled by up to 3 dB mid-fade, once every loop (a pulse in the engine
    # every 2.4 s). Their correlation over the fade, per channel, sets how much of that to take back, as
    # build_custom_soundbank.make_cycle_loop does
    tc = tail - tail.mean(axis=0, keepdims=True)
    hc = head - head.mean(axis=0, keepdims=True)
    corr = np.sum(tc * hc, axis=0) / (np.linalg.norm(tc, axis=0) * np.linalg.norm(hc, axis=0) + 1e-12)
    comp = 1.0 / np.sqrt(1.0 + 2.0 * np.clip(corr, 0.0, 1.0)[None, :] * g_out * g_in)
    z[:xf_n] = (tail * g_out + head * g_in) * comp

    # Remove DC offset
    z = z - np.mean(z, axis=0, keepdims=True)

    # Micro-bridge (32 samples = 0.67 ms) at wrap-around to zero so both ends meet at 0.0 with zero step jump
    bridge = 32
    ramp = np.sin(np.linspace(0.0, np.pi * 0.5, bridge, dtype=np.float32))[:, None]
    z[:bridge] *= ramp
    z[-bridge:] *= ramp[::-1]
    return z


def max_loop_s_of(section: dict[str, Any], whole: bool, where: str) -> float:
    """A section's `maxLoopS` (0: none): the longest a recording it loops whole is kept (whole_loop). It qualifies
    `wholeLoops`, so a section that sets it on a car without whole loops is refused"""
    max_loop_s = float(section.get("maxLoopS", 0.0))
    if max_loop_s < 0.0 or (max_loop_s > 0.0 and not whole):
        raise ValueError(f"{where}.maxLoopS: a positive length, for a car whose engine has `wholeLoops`")
    return max_loop_s


def close_seam(x: np.ndarray, fade_s: float) -> np.ndarray:
    """
    A whole recording's end faded over its start (`seamFadeMs`), so the wrap has no step: the loop is `fade_s` shorter,
    its last sample followed by the one that followed it in the recording. The two sides' correlation sets how much of
    the equal-power fade's swell is taken back, as in make_seamless_loop
    """
    n = int(round(fade_s * RATE))
    if n < 2 or len(x) <= 4 * n:
        return x
    head, tail = x[:n], x[-n:]
    t = np.linspace(0.0, 1.0, n, dtype=np.float32)[:, None]
    g_out, g_in = np.cos(t * np.pi * 0.5), np.sin(t * np.pi * 0.5)
    hc = head - head.mean(axis=0, keepdims=True)
    tc = tail - tail.mean(axis=0, keepdims=True)
    corr = np.sum(tc * hc, axis=0) / (np.linalg.norm(tc, axis=0) * np.linalg.norm(hc, axis=0) + 1e-12)
    comp = 1.0 / np.sqrt(1.0 + 2.0 * np.clip(corr, 0.0, 1.0)[None, :] * g_out * g_in)
    out = x[:-n].copy()
    out[:n] = (tail * g_out + head * g_in) * comp
    return out.astype(np.float32)


def whole_loop(x: np.ndarray, max_loop_s: float = 0.0, seam_fade_s: float = 0.0) -> np.ndarray:
    """
    A recording looped whole (`wholeLoops`), as the bank loops it: no window, no crossfade (unless `seamFadeMs` closes
    a recording whose ends do not meet, close_seam). With `maxLoopS`, one longer
    than that is looped seamlessly at that length instead (its steadiest window, the XFADE_S phase-aligned crossfade),
    for a long recording whose every second sounds alike. One option, set on the section whose loops it caps:
    `engineFromBank` for the engine's (the Porsche 911 RSR's, 10 s), a `transmission` for its own (the MTRacing 496R's
    172 s on-load whine, 60 s, its engine's whole recordings, one of them 60.1 s, left whole)
    """
    if max_loop_s > 0.0 and len(x) > max_loop_s * RATE:
        return make_seamless_loop(ensure_2d(x), max_loop_s, XFADE_S, RATE)
    return close_seam(ensure_2d(x).copy(), seam_fade_s)


def scale_under_peak(x: np.ndarray, target_rms: float, peak_ceiling: float = 0.92) -> np.ndarray:
    """Scaled to target_rms, or lower where that would put its peaks over peak_ceiling: nothing saturated"""
    cur, pk = rms(x), float(np.max(np.abs(x))) if len(x) else 0.0
    if cur < 1e-9:
        return x
    k = min(target_rms / cur, peak_ceiling / max(pk, 1e-9))
    return (x * k).astype(np.float32)


def level_signal(x: np.ndarray, target_rms: float, peak_ceiling: float = 0.92) -> np.ndarray:
    """Scale signal to target_rms with soft tanh saturation if peaks exceed peak_ceiling."""
    cur = rms(x)
    if cur < 1e-6:
        return x
    y = x * (target_rms / cur)
    pk = float(np.max(np.abs(y)))
    if pk > peak_ceiling:
        # Soft-knee limiting above 0.75 so RMS stays consistent without clipping
        knee = 0.75
        above = np.maximum(0.0, np.abs(y) - knee)
        y = np.sign(y) * np.minimum(np.abs(y), knee + (peak_ceiling - knee) * np.tanh(above / (peak_ceiling - knee)))
    # Re-pin loop endpoints to 0.0 if soft limiter touched them
    y[0] = 0.0
    y[-1] = 0.0
    return y.astype(np.float32)


def encode_ogg(ffmpeg: str | None, x: np.ndarray, out_path: Path, force_mono: bool | None = None, quality: int = 4) -> int:
    """Encode float32 array (frames, ch) to Ogg Vorbis at RATE Hz, returning encoded channel count (no ffmpeg, None:
    the built-in codec)."""
    x = ensure_2d(x)
    use_mono = force_mono if force_mono is not None else is_effectively_mono(x)
    if use_mono and x.shape[1] > 1:
        x = x.mean(axis=1, keepdims=True)
    pcm = (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if ffmpeg is None:
        # The built-in codec: libvorbisenc's quality q/10, as ffmpeg's -q:a q gives it, through libsndfile (whose
        # compression level is 1 - quality). Written a block at a time: libsndfile's Vorbis writer is safest so
        import soundfile

        with soundfile.SoundFile(str(out_path), "w", RATE, pcm.shape[1], format="OGG", subtype="VORBIS",
                                 compression_level=1.0 - quality / 10.0) as f:
            for i in range(0, len(pcm), 8192):
                f.write(pcm[i : i + 8192])
        return int(pcm.shape[1])
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tmp_wav = tf.name
    try:
        with wave.open(tmp_wav, "wb") as w:
            w.setnchannels(pcm.shape[1])
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                tmp_wav,
                "-c:a",
                "libvorbis",
                "-q:a",
                str(quality),
                str(out_path),
            ],
            check=True,
        )
    finally:
        if os.path.exists(tmp_wav):
            os.remove(tmp_wav)
    return int(pcm.shape[1])


def prepare_oneshot(x: np.ndarray, max_s: float = 1.35, target_peak: float = 0.78, trim_onset: bool = True) -> np.ndarray:
    """Trim leading silence and excessive tail from a one-shot sample and normalize peak. `trim_onset` False: the lead-in
    kept, for a recording whose start is when it is heard (an rpm shot: the runtime plays it from its first frame)"""
    x = ensure_2d(x).copy()
    env = np.abs(x).max(axis=1)
    pk = float(env.max())
    if pk < 1e-5:
        return x[: int(0.2 * RATE)]
    # Find onset (first frame exceeding 3% of peak)
    onset_idx = np.where(env > pk * 0.03)[0]
    start = max(0, int(onset_idx[0]) - int(0.008 * RATE)) if len(onset_idx) > 0 and trim_onset else 0
    x = x[start:]
    max_frames = int(round(max_s * RATE))
    if len(x) > max_frames:
        x = x[:max_frames].copy()
    # Apply 5ms fade-in and 25ms fade-out
    fi = min(int(0.005 * RATE), len(x) // 4)
    fo = min(int(0.025 * RATE), len(x) // 3)
    if fi > 0:
        x[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)[:, None]
    if fo > 0:
        x[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)[:, None]
    cur_pk = float(np.abs(x).max())
    if cur_pk > 1e-5:
        x = x * (target_peak / cur_pk)
    return x.astype(np.float32)


def derive_limiter_from_high_rpm(high_on_x: np.ndarray, freq_hz: float = 12.5, dur_s: float = 0.88) -> np.ndarray:
    """Derive a rev-limiter fuel/ignition cut stutter one-shot from the car's highest-RPM on-throttle sample."""
    need = int(round(dur_s * RATE))
    seg = pick_steady_window(high_on_x, need).mean(axis=1, keepdims=True)
    t = np.arange(need, dtype=np.float32) / RATE
    # Sharp 12.5 Hz limiter cut envelope
    pulse = 0.14 + 0.86 * np.power(0.5 + 0.5 * np.cos(2.0 * np.pi * freq_hz * t), 1.8)
    seg = seg * pulse[:, None]
    return prepare_oneshot(seg, max_s=dur_s, target_peak=0.78)


def from_onset(x: np.ndarray, pre_s: float = 0.004) -> np.ndarray:
    """The clip from just before its first strong transient (a backfire recording starts with silence or a lead-in)."""
    a = np.abs(x[:, 0]) if x.ndim == 2 else np.abs(x)
    peak = float(a.max()) if len(a) else 0.0
    if peak <= 1e-6:
        return x
    hit = int(np.argmax(a > 0.25 * peak))
    return x[max(0, hit - int(pre_s * RATE)) :]


def derive_shift_from_bank(
    base_x: np.ndarray, high_off_x: np.ndarray, role: str
) -> np.ndarray:
    """Derive gear_up, gear_down, or shift_cut from the bank's exhaust crack (a backfire) + engine bark.

    A seamless-shift F1 upshift is an ignition cut: a short exhaust crack as the engine drops onto the next gear,
    not a gearbox noise. The base is a backfire recording, taken from its onset."""
    base_m = from_onset(ensure_2d(base_x).mean(axis=1, keepdims=True))
    off_m = pick_steady_window(high_off_x, int(0.25 * RATE)).mean(axis=1, keepdims=True)
    if role == "gear_up":
        dur = int(0.16 * RATE)
        seg = base_m[: min(len(base_m), dur)].copy()
        if len(seg) < dur:
            seg = np.pad(seg, ((0, dur - len(seg)), (0, 0)))
        seg = pitch_resample(seg, 1.08, 1.0)[:dur]
        t = np.linspace(0.0, 1.0, len(seg), dtype=np.float32)[:, None]
        seg *= np.exp(-t * 9.0)
        return prepare_oneshot(seg, max_s=0.16, target_peak=0.76)
    if role == "gear_down":
        dur = int(0.22 * RATE)
        clunk = base_m[: min(len(base_m), dur)].copy()
        if len(clunk) < dur:
            clunk = np.pad(clunk, ((0, dur - len(clunk)), (0, 0)))
        clunk = pitch_resample(clunk, 0.92, 1.0)[:dur]
        t = np.linspace(0.0, 1.0, len(clunk), dtype=np.float32)[:, None]
        bark = off_m[: len(clunk)] * np.sin(t * np.pi) * 0.65
        seg = clunk * np.exp(-t * 7.0) * 0.75 + bark
        return prepare_oneshot(seg, max_s=0.22, target_peak=0.75)
    # shift_cut: punchy low-mid ignition cut thump
    dur = int(0.13 * RATE)
    seg = base_m[: min(len(base_m), dur)].copy()
    if len(seg) < dur:
        seg = np.pad(seg, ((0, dur - len(seg)), (0, 0)))
    b, a = signal.butter(2, 950.0 / (RATE * 0.5), btype="low")
    seg = signal.lfilter(b, a, seg, axis=0).astype(np.float32)
    t = np.linspace(0.0, 1.0, len(seg), dtype=np.float32)[:, None]
    seg *= np.exp(-t * 10.0)
    return prepare_oneshot(seg, max_s=0.13, target_peak=0.75)


def derive_blowoff_from_turbo(turbo_x: np.ndarray) -> np.ndarray:
    """Derive a turbo blow-off valve flutter/release one-shot from the car's turbo sample."""
    dur = int(0.32 * RATE)
    seg = pick_steady_window(turbo_x, dur).mean(axis=1, keepdims=True)
    t = np.linspace(0.0, 1.0, dur, dtype=np.float32)
    flutter = (0.65 + 0.35 * np.cos(2.0 * np.pi * 26.0 * t)) * np.exp(-t * 6.5)
    seg = seg * flutter[:, None]
    return prepare_oneshot(seg, max_s=0.32, target_peak=0.68)


def derive_overrun_pops(high_off_x: np.ndarray, count: int = 3, is_ext: bool = False) -> list[np.ndarray]:
    """Extract distinct overrun exhaust crackle/pop transients from high-RPM off-throttle deceleration."""
    x = ensure_2d(high_off_x).mean(axis=1, keepdims=True)
    dur = int(0.20 * RATE)
    pops: list[np.ndarray] = []
    step = max(dur, (len(x) - dur) // (count + 2))
    t = np.linspace(0.0, 1.0, dur, dtype=np.float32)[:, None]
    env = np.sin(np.minimum(1.0, t * 12.0) * np.pi * 0.5) * np.exp(-t * (8.5 if is_ext else 10.5))
    b, a = signal.butter(2, [120.0 / (RATE * 0.5), (4200.0 if is_ext else 3000.0) / (RATE * 0.5)], btype="band")
    for i in range(count):
        pos = min(len(x) - dur, (i + 1) * step)
        seg = signal.lfilter(b, a, x[pos : pos + dur], axis=0).astype(np.float32) * env
        pops.append(prepare_oneshot(seg, max_s=0.20, target_peak=0.74))
    return pops


def derive_transmission_from_engine(mid_on_x: np.ndarray, is_on: bool = True) -> np.ndarray:
    """Extract high-frequency straight-cut gear whine harmonic band from interior recording when bank has none."""
    need = int((LOOP_S + XFADE_S + 0.5) * RATE)
    seg = pick_steady_window(mid_on_x, need).mean(axis=1, keepdims=True)
    band = [1650.0 / (RATE * 0.5), 4400.0 / (RATE * 0.5)] if is_on else [1400.0 / (RATE * 0.5), 3600.0 / (RATE * 0.5)]
    b, a = signal.butter(2, band, btype="band")
    whine = signal.lfilter(b, a, seg, axis=0).astype(np.float32)
    loop = make_seamless_loop(whine, LOOP_S, XFADE_S, RATE)
    return level_signal(loop, 0.042 if is_on else 0.028)


class LazyBank:
    """On-demand decoder for an FMOD .bank file's FSB5 subsounds across all embedded FSB5 containers."""

    def __init__(self, bank_path: str | Path, ffmpeg: str | None = FFMPEG_DEFAULT, raw_pcm16: bool = False,
                 eq3_parallel: bool = False) -> None:
        self.bank_path = Path(bank_path)
        self.ffmpeg = ffmpeg
        self.raw_pcm16 = raw_pcm16
        # Its event tables' three-band EQs as the runtime's parallel bands (FmodEventTables)
        self.eq3_parallel = eq3_parallel
        self.items, _ = load_fsbs_from_bank(self.bank_path)
        self._cache: dict[int, np.ndarray] = {}

    def get(self, spec: str | int) -> tuple[str, np.ndarray]:
        idx: int | None = None
        if isinstance(spec, int):
            idx = spec
        elif "#" in spec:
            name_part, idx_str = spec.rsplit("#", 1)
            cand_idx = int(idx_str)
            if 0 <= cand_idx < len(self.items) and self.items[cand_idx][1].name == name_part:
                idx = cand_idx
            else:
                spec = name_part

        if idx is None:
            for i, (_, s) in enumerate(self.items):
                if s.name == spec:
                    idx = i
                    break
        if idx is None or not (0 <= idx < len(self.items)):
            raise KeyError(f"Sample '{spec}' not found in {self.bank_path.name}")

        if idx not in self._cache:
            fsb, s = self.items[idx]
            try:
                arr, _ = decode_sample(fsb, s, RATE, self.ffmpeg, self.raw_pcm16)
            except SampleError:
                raise
            except Exception as err:
                raise SampleError(idx, s.name, f"{type(err).__name__}: {err}") from err
            self._cache[idx] = arr
        return self.items[idx][1].name, self._cache[idx]

    def get_whole_loop(self, idx: int) -> tuple[str, np.ndarray]:
        """A looping recording whole, as FMOD loops it (from its first frame to its last, its subsound carrying no loop
        points of its own), at RATE: resampled as one period of a periodic signal, so its last frame runs into its first
        as it does in the bank (a plain resample fades both ends through the filter's zero padding: a dip at each wrap)"""
        if not (0 <= idx < len(self.items)):
            raise KeyError(f"Sample '{idx}' not found in {self.bank_path.name}")
        key = -1 - idx
        if key not in self._cache:
            fsb, s = self.items[idx]
            try:
                x, sr = decode_sample(fsb, s, int(s.frequency), self.ffmpeg, self.raw_pcm16)
            except SampleError:
                raise
            except Exception as err:
                raise SampleError(idx, s.name, f"{type(err).__name__}: {err}") from err
            x = ensure_2d(x)
            if sr != RATE and len(x) > 0:
                x = signal.resample(x.astype(np.float64), int(round(len(x) * RATE / sr)), axis=0)
            self._cache[key] = np.asarray(x, dtype=np.float32)
        return self.items[idx][1].name, self._cache[key]


# A loop file's level when its gain table carries the bank's own level, and the on-load mix's average level at full
# throttle (both the middle of the repository's level curve, 0.165 to 0.22)
BANK_MIX_FILE_RMS = 0.2
BANK_MIX_RMS = 0.2


def stereo_bleed(x: np.ndarray, share: float) -> np.ndarray:
    """A stereo recording with each channel taking `share` of the other (L + share R, R + share L). A mono one plays in
    both channels, so it takes its own share: (1 + share) x"""
    x = ensure_2d(x)
    if x.shape[1] == 1:
        return (x * (1.0 + share)).astype(np.float32)
    return np.concatenate([x[:, :1] + share * x[:, 1:2], x[:, 1:2] + share * x[:, :1]], axis=1).astype(np.float32)


def fold_stereo(x: np.ndarray) -> np.ndarray:
    """A stereo recording folded to the centre, (L + R) / sqrt 2: what FMOD's spatialiser makes of it as a point source"""
    x = ensure_2d(x)
    return x if x.shape[1] == 1 else ((x[:, :1] + x[:, 1:2]) / np.sqrt(2.0)).astype(np.float32)


def _table_at(table: list[tuple[float, float]] | list[list[float]], x: float) -> float:
    return float(np.interp(x, [p[0] for p in table], [p[1] for p in table]))


def _rate_at(rec: dict[str, Any], x: float) -> float:
    """A loop's playback rate at `x` rpm: its rate table, or rpm over its root"""
    return _table_at(rec["rate"], x) if "rate" in rec else x / max(1e-9, float(rec["root"]))


# ---------------------------------------------------------------------------------------------------------------------
# The tracks' and masters' effects (`engineFromBank.trackEffects`). An engine event's tracks and its master carry their
# own DSP after the instruments, at fixed frequencies: three-band EQs (FMOD's 3-EQ, its bands split by Linkwitz-Riley
# crossovers), SFX reverbs (with their own dry level), low-passes and parametric EQs (one peaking band). A loop is baked
# through the chains of the tracks it plays on, each reverb's wet sound added by circular convolution (a loop is
# periodic, so this is the reverb's steady state). Copies of one recording that start together on several tracks add as amplitudes through their chains, with
# the crossovers' phase: tracks with different crossovers put them out of step, and they partly cancel (measured with
# the FMOD runtime: the M6's two outside copies of one recording sum 1 dB under the louder alone, as this model has it).
# Voices that start apart add as powers. The player pitches a loop by rpm / root, so each is baked as heard at its
# typical rate (`bake_rate`): a frequency f in the loop is heard at f times that rate. Panners and plugins are not
# followed. An engine's distortion (`engineFromBank.distortion`) is a waveshaper on its track's input, so it is the one
# effect that is not a response: it is run on the loop in time, at the level the instrument reaches its track with
# ---------------------------------------------------------------------------------------------------------------------

FX_LOWPASS, FX_PARAM_EQ, FX_SFX_REVERB, FX_THREE_EQ = 3, 12, 19, 28
# The distortion effect: the core's type, and the id a bank's effect carries for it (the FMOD runtime builds an effect
# with that id as "FMOD Distortion", its one parameter "Level", 0-1; read from the runtime's DSP graph of the Euro
# NASCAR's engine events)
FX_DISTORTION = (9, 0x4D46000F)
# An SFX reverb's wet power against its input, for white noise in: its wet level plus this rule on its decay time (s).
# Measured with the FMOD runtime on the BMW M6 GT3's engine tracks: 1.5 s reverbs at -6 dB wet play 1.4 to 2.2 dB under
# their dry, the cockpit master's 150 ms one 9.5 dB under, a 1.5 s one with its dry at +7 dB 8.5 dB under
REVERB_WET_DB_1S, REVERB_WET_DB_PER_DECADE = 2.84, 7.7


def chain_effects(tables: FmodEventTables, chain: list[dict[str, Any]], values: dict[str, float],
                  distortion: bool = False, curves_add: bool = False) -> list[dict[str, Any]]:
    """The effects this port follows on a track's chain (track first, master last), their parameters at these values
    (an automated one at its curve's value): `eq3`, `reverb`, `lowpass` (only where it closes below 20 kHz) and `peq` (a
    parametric EQ's one band: its centre, its width in octaves and its gain parameter in dB, left out at 0 dB).
    `distortion` (`engineFromBank.distortion`): also `distortion`, its level, left out at 0. `curves_add`
    (`engineFromBank.effectCurvesAdd`): a parameter several curves automate is their values' sum, as the runtime plays
    it, not the first curve's alone (the Euro NASCAR's outside tracks' mid-band gain: a curve over the revs plus one over
    the throttle, -0.09 dB + -8.45 dB = -8.54 dB at 4800 rpm shut and 0.41 - 8.44 = -8.03 at 6000 in the runtime's DSP
    graph)"""
    out: list[dict[str, Any]] = []
    for bus in chain:
        for guid in bus["effects"]:
            fx = tables.effects.get(guid)
            if not fx:
                continue
            vals = list(fx.get("values", []))
            for pr in fx["props"]:
                k = pr["prop"] - 1000
                summed: list[float] = []
                for c in pr["ctrls"] if curves_add else pr["ctrls"][:1]:
                    ct = tables.ctrls[c]
                    pname = tables.param_name(ct["param"])
                    if 0 <= k < len(vals) and pname in values:
                        summed.append(fmod_map(tables.maps[pr["map"]], fmod_curve_at(tables.curves[ct["curve"]], tables.curve_kinds[ct["curve"]], values[pname])))
                if summed:
                    vals[k] = sum(summed)
            if fx["dsp"] == FX_THREE_EQ and len(vals) >= 6:
                out.append({"kind": "eq3", "db": vals[0:3], "hz": vals[3:5], "slope": int(vals[5]), "id": guid.hex(),
                            **({"bands": "parallel"} if tables.eq3_parallel and int(vals[5]) in (0, 2) else {})})
            elif fx["dsp"] == FX_SFX_REVERB and len(vals) >= 13:
                keys = ("decayMs", "earlyMs", "lateMs", "hfRefHz", "hfRatio", "diffusion", "density", "lowShelfHz",
                        "lowShelfDb", "highCutHz", "earlyLateMix", "wetDb", "dryDb")
                out.append({"kind": "reverb", **dict(zip(keys, vals[:13])), "id": guid.hex()})
            elif fx["dsp"] == FX_LOWPASS and vals and vals[0] < 20000.0:
                out.append({"kind": "lowpass", "hz": vals[0], "resonance": vals[1] if len(vals) > 1 else 1.0, "id": guid.hex()})
            elif fx["dsp"] == FX_PARAM_EQ and len(vals) >= 3 and abs(vals[2]) > 1e-3:
                out.append({"kind": "peq", "hz": vals[0], "octaves": vals[1], "db": vals[2], "id": guid.hex()})
            elif distortion and fx["dsp"] in FX_DISTORTION and vals and vals[0] > 1e-4:
                out.append({"kind": "distortion", "level": min(0.999, float(vals[0])), "id": guid.hex()})
    return out


def distort(x: np.ndarray, level: float, in_db: float) -> np.ndarray:
    """FMOD's distortion at this level on a signal that reaches it `in_db` above the recording as stored: the waveshaper
    (1 + k) x / (1 + k |x|), k = 2 level / (1 - level), its output scaled back by the same gain. Its gain is 1 + k on a
    quiet signal (+10 dB at level 0.52) and less as the signal nears full scale"""
    g = 10.0 ** (in_db / 20.0)
    k = 2.0 * level / (1.0 - level)
    y = g * x.astype(np.float64)
    return ((1.0 + k) * y / (1.0 + k * np.abs(y)) / g).astype(np.float32)


def _butter_s(f: np.ndarray, hz: float, order: int, high: bool) -> np.ndarray:
    """An analog Butterworth low- or high-pass's complex response at these frequencies"""
    s = 1j * np.maximum(f, 1e-9) / hz
    den = np.ones_like(s)
    for k in range(order // 2):
        den = den * (s * s + 2.0 * np.sin((2 * k + 1) * np.pi / (2 * order)) * s + 1.0)
    if order % 2:
        den = den * (s + 1.0)
    return (s ** order if high else 1.0) / den


def _effect_resp(stage: dict[str, Any], f: np.ndarray, sr: int = RATE) -> np.ndarray:
    """One effect's complex response at these frequencies (Hz, as heard): a 3-EQ's bands over Linkwitz-Riley crossovers
    (each a Butterworth squared, of half its slope's order: 12, 24 or 48 dB per octave; the low band through the upper
    crossover's all-pass, so the bands stay in phase), a low-pass's 2-pole response, a parametric EQ's peaking biquad at
    the mixer's rate, a reverb's dry level. The runtime's parametric band is twice as deep as its gain parameter (the
    cookbook filter's A = 10^(dB / 20), not dB / 40), its width the octaves it is given: measured on the CAT04's masters'
    400 Hz, 5-octave band that the throttle takes from -1.5 to +1.5 dB, a loop soloed at eight throttle steps moved 5.9 dB
    at 500 Hz shut to open, and this response matched its octave bands within 0.2 dB rms (the textbook depth, 1.5 dB
    rms). A 12 dB
    crossover's high band is inverted, as a Linkwitz-Riley crossover of odd half-order sums flat only so: in phase, its
    two bands cancel at the crossover (measured on the MTRacing 496R's cockpit overrun, a +5 dB low band crossing at
    400 Hz: the runtime plays it 6.5 dB over its volumes, where the notch had it near 0).
    A 3-EQ with `bands: parallel` (a car's `eq3Parallel`; 12 and 48 dB slopes) is the runtime's own: three bands side by
    side, the low the lower crossover's low-pass alone, the mid its high-pass times the upper's low-pass, the high the
    upper crossover's high-pass alone, the 12 dB mid band inverted. Measured on the 496R's cockpit tracks, each band and
    the flat EQ against the EQ moved out of band (cross-spectra of the runtime's renders): within 0.02-0.3 dB rms over
    150 Hz-6 kHz, where the model above is 1.4-3.4 dB off. Crossovers under an octave apart notch even a flat EQ there
    (its 600 and 1000 Hz 48 dB ones by 22 dB each), as the tree above cannot. Its 24 dB EQ fits neither (left as above)"""
    if stage["kind"] == "eq3":
        order = {0: 1, 1: 2, 2: 4}.get(stage["slope"], 2)
        if stage.get("bands") == "parallel":
            g = [10.0 ** (d / 20.0) for d in stage["db"]]
            lp1, hp1, lp2, hp2 = (_butter_s(f, stage["hz"][i], order, h) ** 2 for i, h in ((0, False), (0, True), (1, False), (1, True)))
            return g[0] * lp1 + (-1.0 if order % 2 else 1.0) * g[1] * hp1 * lp2 + g[2] * hp2
        sign = -1.0 if order % 2 else 1.0
        lp1, hp1 = (_butter_s(f, stage["hz"][0], order, h) ** 2 * (sign if h else 1.0) for h in (False, True))
        lp2, hp2 = (_butter_s(f, stage["hz"][1], order, h) ** 2 * (sign if h else 1.0) for h in (False, True))
        g = [10.0 ** (d / 20.0) for d in stage["db"]]
        return g[0] * lp1 * (lp2 + hp2) + g[1] * hp1 * lp2 + g[2] * hp1 * hp2
    if stage["kind"] == "peq":
        a = 10.0 ** (stage["db"] / 20.0)
        w0 = 2.0 * np.pi * min(stage["hz"], 0.49 * sr) / sr
        alpha = np.sin(w0) * np.sinh(np.log(2.0) / 2.0 * stage["octaves"] * w0 / np.sin(w0))
        z1 = np.exp(-1j * 2.0 * np.pi * np.minimum(f, 0.5 * sr) / sr)
        num = (1.0 + alpha * a) - 2.0 * np.cos(w0) * z1 + (1.0 - alpha * a) * z1 * z1
        return num / ((1.0 + alpha / a) - 2.0 * np.cos(w0) * z1 + (1.0 - alpha / a) * z1 * z1)
    if stage["kind"] == "lowpass":
        w = f / stage["hz"]
        q = max(0.5, stage["resonance"]) / np.sqrt(2.0)
        return 1.0 / (1.0 - w ** 2 + 1j * w / q)
    if stage["kind"] == "distortion":
        # (Run on the loop in time, apply_track_effects)
        return np.ones(np.shape(f), dtype=complex)
    return np.full(np.shape(f), 10.0 ** (stage["dryDb"] / 20.0), dtype=complex)


def _effect_mag(stage: dict[str, Any], f: np.ndarray) -> np.ndarray:
    """One effect's gain at these frequencies (Hz, as heard)"""
    return np.abs(_effect_resp(stage, f))


def effects_gain_db(stages: list[dict[str, Any]]) -> float:
    """A chain's gain at 1 kHz (dB): where an engine's level is judged"""
    f = np.array([1000.0])
    return float(20.0 * np.log10(np.prod([_effect_mag(s, f)[0] for s in stages]) if stages else 1.0))


def _shelf_mag(f: np.ndarray, hz: float, db: float, low: bool) -> np.ndarray:
    """A first-order shelf's gain (db below `hz` for a low shelf, above it for a high one)"""
    g = 10.0 ** (db / 20.0)
    s = 1.0 / np.sqrt(1.0 + (f / hz) ** 2) if low else (f / hz) / np.sqrt(1.0 + (f / hz) ** 2)
    return np.sqrt(1.0 + (g * g - 1.0) * s * s)


def _reverb_wet_spectrum(stage: dict[str, Any], n: int, rate: float, sr: int = RATE) -> np.ndarray:
    """The rfft of a reverb's wet impulse response folded onto an n-sample loop played at `rate`: noise decaying over its
    decay time (its high band, above hfRefHz, over hfRatio % of it) after its late delay, cut above highCutHz and
    shelved below lowShelfHz, at REVERB_WET_DB_* of its input's power. Seeded by the effect, so a port is repeatable"""
    decay = max(0.05, stage["decayMs"] / 1000.0) * rate
    length = int(min(8.0, 3.0 * decay + stage["lateMs"] / 1000.0 * rate) * sr) + 1
    rng = np.random.default_rng(zlib.crc32(stage["id"].encode()))
    noise = rng.standard_normal(length)
    t = np.arange(length) / sr - stage["lateMs"] / 1000.0 * rate
    env_lo = np.where(t >= 0, np.exp(-6.91 * np.maximum(t, 0) / decay), 0.0)
    env_hi = np.where(t >= 0, np.exp(-6.91 * np.maximum(t, 0) / (decay * max(0.1, stage["hfRatio"] / 100.0))), 0.0)
    spec = np.fft.rfft(noise)
    f = np.fft.rfftfreq(length, 1.0 / sr) * rate
    split = 1.0 / (1.0 + (f / max(20.0, stage["hfRefHz"])) ** 4)
    ir = np.fft.irfft(spec * split, length) * env_lo + np.fft.irfft(spec * (1.0 - split), length) * env_hi
    ir *= np.sqrt(10.0 ** ((stage["wetDb"] + REVERB_WET_DB_1S + REVERB_WET_DB_PER_DECADE * np.log10(decay / rate)) / 10.0) / np.sum(ir ** 2))
    folded = np.zeros(n)
    for i in range(0, length, n):
        part = ir[i : i + n]
        folded[: len(part)] += part
    fl = np.fft.rfftfreq(n, 1.0 / sr) * rate
    hc = 1.0 / np.sqrt(1.0 + (fl / max(20.0, stage["highCutHz"])) ** 4)
    return np.fft.rfft(folded) * hc * _shelf_mag(np.maximum(fl, 1e-3), max(20.0, stage["lowShelfHz"]), stage["lowShelfDb"], True)


FxGroup = tuple[float, list[tuple[float, list[dict[str, Any]]]]]


def apply_track_effects(loop: np.ndarray, groups: list[FxGroup], rate: float, sr: int = RATE, drive_db: float = 0.0) -> np.ndarray:
    """A periodic loop through its tracks' chains, heard at `rate`. `groups`: the voices it stands for, each with its
    energy and its copies (each copy's energy and chain). A voice's copies start together, so their chains' complex
    responses add at their amplitudes (sqrt of energy); voices add as powers at their energies' shares, as a zero-phase
    response. Each reverb's wet sound, through what precedes and follows it on its chain, adds as power. A distortion,
    the first effect on its chains, shapes the loop first, at its copies' level and input level weighted by their
    energies (`inDb`, the instrument's level into its track) and `drive_db` more (what folding the recording to one
    channel added to its level)"""
    dist = [(e, s) for _g, copies in groups for e, st in copies for s in st[:1] if s["kind"] == "distortion"]
    if any(s["kind"] == "distortion" for _g, copies in groups for _e, st in copies for s in st[1:]):
        raise ValueError("a distortion after another effect on a track's chain is not followed")
    if dist:
        w = sum(max(0.0, e) for e, _s in dist) or 1.0
        level = sum(max(0.0, e) * s["level"] for e, s in dist) / w
        in_db = sum(max(0.0, e) * s["inDb"] for e, s in dist) / w
        loop = distort(ensure_2d(loop), level, in_db + drive_db)
    x = ensure_2d(loop).astype(np.float64)
    n = len(x)
    total = sum(e for e, _ in groups)
    if total <= 0 or not any(st for _, copies in groups for _, st in copies):
        return loop
    f = np.fft.rfftfreq(n, 1.0 / sr) * rate
    X = np.fft.rfft(x, axis=0)
    power = np.zeros_like(f)
    wet = np.zeros_like(X)
    for energy, copies in groups:
        share = energy / total
        amps = [np.sqrt(max(0.0, e)) for e, _ in copies]
        amp_total = sum(amps)
        if amp_total <= 0:
            continue
        dry = np.zeros(f.shape, dtype=complex)
        for a, (_e, stages) in zip(amps, copies):
            w = a / amp_total
            resps = [_effect_resp(s, f) for s in stages]
            dry += w * (np.prod(resps, axis=0) if resps else 1.0)
            mags = [np.abs(r) for r in resps]
            for i, s in enumerate(stages):
                if s["kind"] != "reverb":
                    continue
                pre = np.prod(mags[:i], axis=0) if i else 1.0
                post = np.prod(mags[i + 1 :], axis=0) if i + 1 < len(mags) else 1.0
                wet += (np.sqrt(share) * w * pre * post * _reverb_wet_spectrum(s, n, rate, sr))[:, None] * X
        power += share * np.abs(dry) ** 2
    y = np.fft.irfft(np.sqrt(power)[:, None] * X + wet, n, axis=0)
    return y.astype(np.float32)


def bake_rate(rec: dict[str, Any], lo: float, hi: float) -> float:
    """The rate a loop is typically heard at: its playback rate's log mean from `lo` to `hi` rpm, by its gain's power"""
    xs = np.arange(lo, hi + 1.0, 50.0)
    w = np.array([_table_at(rec["gain"], x) ** 2 for x in xs])
    if w.sum() <= 0:
        return 1.0
    return float(np.exp(np.sum(w * np.log([max(1e-3, _rate_at(rec, x)) for x in xs])) / w.sum()))


def merge_one_pitch_voices(mix: dict[str, Any], join_paces: bool = False) -> dict[str, Any]:
    """An automatic view (`auto_engine_view`) with the voices of one recording at one pitch made one loop. The event
    starts them as voices of their own where their sheet ranges differ, so in FMOD their phases fall where they may and
    their powers add; here every loop plays from the start together, and copies of one recording at one pitch would add
    as amplitudes (or comb-filter, from different offsets). One loop at their powers' sum (as gain over rpm times gain
    over throttle, the sum's first singular pair) gives FMOD's level without the copies. Voices that start together
    (one range, one offset, one pitch: copies whose tables were sampled at their own curves' points; each carries a
    `startKey` with `voicesInStep`, else each is its own) are in step in FMOD, so their amplitudes add before the powers do (measured on the Mazda MX-5 NE GT4's outside idle recording, nine
    copies on [0, 2400): 3.6 to 5.3 dB over their power sum, 0.2 to 0.5 dB under their amplitude sum, from the event's
    start and on re-entry from above). The loudest voice keeps its offset; the group's pace (one voice whose rate every
    other voice keeps wherever it sounds, the loudest when it does) gives the loop its root and rate. A voice's rate is
    only its own over its instrument's range: past it, held at its end, where it no longer sounds. `join_paces`
    (`joinPaces`): groups of one recording that keep one pace once every voice has found its group join (below)"""

    def heard_at(rec: dict[str, Any]) -> list[float]:
        return [x for x, g in rec["gain"] if g > 1e-6 and x >= 100.0]

    def keeps_pace(rec: dict[str, Any], pace: dict[str, Any]) -> bool:
        heard = heard_at(rec)
        return bool(heard) and all(abs(_rate_at(rec, x) / max(1e-9, _rate_at(pace, x)) - 1.0) < 0.005 for x in heard)

    for layer in mix["layers"].values():
        groups: list[list[dict[str, Any]]] = []
        paces: list[dict[str, Any]] = []
        for rec in sorted(layer["recordings"], key=lambda r: -r["energy"]):
            for k, group in enumerate(groups):
                if group[0]["sample"] != rec["sample"]:
                    continue
                if keeps_pace(rec, paces[k]):
                    group.append(rec)
                    break
                # (this voice's rate is the one the group's voices keep where they sound, and it sounds past them)
                if heard_at(rec) and all(keeps_pace(r, rec) for r in group):
                    group.append(rec)
                    paces[k] = rec
                    break
            else:
                groups.append([rec])
                paces.append(rec)
        # A group's pace can change after a voice was turned away from it (Yezhrod's Vanwall's cockpit overrun: four
        # voices of one recording, each over its own range on a segment of one rate line; the one past 8200 rpm came
        # before the voice without a table that became the pace), so with `join_paces` groups whose voices keep
        # another's pace join it. Off by default: it would also join the Nissan GT-R NISMO GT1's outside copy of its
        # 5500 rpm recording, about 50 dB under the voice it plays, into that voice, which its port keeps apart
        joined = join_paces
        while joined:
            joined = False
            for a in range(len(groups)):
                for b in range(len(groups)):
                    if a != b and groups[a][0]["sample"] == groups[b][0]["sample"] and all(keeps_pace(r, paces[a]) for r in groups[b]):
                        groups[a].extend(groups[b])
                        del groups[b], paces[b]
                        joined = True
                        break
                if joined:
                    break
        recordings = []
        for group, pace in zip(groups, paces):
            if len(group) == 1:
                recordings.append(group[0])
                continue
            xs = sorted({float(x) for r in group for x, _g in r["gain"]})
            ts = sorted({float(t) for r in group for t, _v in r["throttle"]})
            # (Voices that start together, over one range from one offset, are in step: their amplitudes add)
            steps: dict[Any, list[dict[str, Any]]] = {}
            for r in group:
                steps.setdefault(r.get("startKey") or id(r), []).append(r)
            power = sum(sum(np.outer([_table_at(r["gain"], x) for x in xs], [_table_at(r["throttle"], t) for t in ts]) for r in rs) ** 2
                        for rs in steps.values())
            u, sv, vt = np.linalg.svd(np.sqrt(power))
            gp, sp = np.abs(u[:, 0]) * sv[0], np.abs(vt[0])
            gx, st = gp * sp.max(), sp / max(1e-12, sp.max())
            lead = {k: v for k, v in group[0].items() if k != "rate"} if pace is not group[0] else group[0]
            paced = {"root": pace["root"], **({"rate": pace["rate"]} if "rate" in pace else {})} if pace is not group[0] else {}
            recordings.append({
                **lead, **paced, "gain": [(x, float(v)) for x, v in zip(xs, gx)], "throttle": _thin([(t, float(v)) for t, v in zip(ts, st)]),
                "instances": sum(r["instances"] for r in group), "energy": float(np.sum(gx ** 2)),
                # (in-step voices' copies as one voice of the chains, so their responses add as amplitudes)
                **({"fx": [part for rs in steps.values() for part in (rs[0].get("fx", []) if len(rs) == 1 else
                           [(float(sum(np.sqrt(e) for r in rs for e, _c in r.get("fx", [])) ** 2), [c for r in rs for _e, cs in r.get("fx", []) for c in cs])])]}
                   if any("fx" in r for r in group) else {}),
            })
        layer["recordings"] = sorted(recordings, key=lambda r: (r["root"], r["sample"]))
        total = sum(r["energy"] for r in recordings)
        layer["blend"] = [
            (t, float(np.sqrt(sum(r["energy"] * _table_at(r["throttle"], t) ** 2 for r in recordings) / total)) if total > 0 else 0.0)
            for t, _b in layer["blend"]
        ]
    return mix


def bank_volume_cap(cfg: dict[str, Any]) -> float | None:
    """`volumeCap`: the bank's volume automation held at FMOD's +10 dB, as the runtime plays it. Off by default: the
    cars ported before it was found were levelled against the runtime without it"""
    return FMOD_VOLUME_CAP_DB if cfg.get("volumeCap") else None


def port_engine_from_bank(
    cfg: dict[str, Any], out_dir: Path, int_bank: LazyBank, ext_bank: LazyBank, ffmpeg: str, manifest: dict[str, Any],
    used_samples: set[str],
) -> dict[str, Any]:
    """
    The engine as the bank's own FMOD events play it (`engineFromBank`: per view, the event and the parameters held
    fixed, e.g. {"int": {"event": "engine_int"}, "ext": {"event": "engine_ext", "fixed": {"Event Cone Angle": 0}}}).

    Each recording an event plays becomes one loop at its own pitch, keyed by its autopitch root, with a `gain` table
    over rpm: its fades and volumes as the event mixes them (bank_engine_view). The player sounds every loop of a layer
    at once, each at its gain and at rate rpm / root, as FMOD does: no anchor crossfade, so no recording ever plays
    against a copy of itself. The throttle's gain on each layer is `throttleGain`; `throttleCurve` is fitted to it for
    what follows the on/off blend elsewhere (the transmission). Levels: a loop file sits at BANK_MIX_FILE_RMS and its
    table carries the recording's own level, the event's volumes, and one scale per view that puts the on-load mix at
    full throttle, averaged from idle (`idleRpm`, else the lowest root) to the limiter, at BANK_MIX_RMS: the bank's balance across
    rpm and between on and off load is kept, while every bank still plays at the same loudness
    """
    spec = cfg["engineFromBank"]
    limiter = float(cfg["limiterRpm"])
    # `wholeLoops`: each recording looped whole, as the bank loops it, instead of a LOOP_S window cut from it and
    # crossfaded (a recording shorter than the window, a limiter's bounce, was tiled with crossfades that smear its beat)
    whole = bool(spec.get("wholeLoops"))
    # `maxLoopS` (whole_loop): the engine's whole loops held to that length; the Porsche 911 RSR's engine plays
    # recordings of 37 to 155 s, which the runtime restarts from their top each time the revs enter their range
    max_loop_s = max_loop_s_of(spec, whole, "engineFromBank")
    seam_fade_s = float(spec.get("seamFadeMs", 0.0)) / 1000.0
    manifest["throttleGain"] = {}
    manifest["throttleCurve"] = {}
    manifest["flatEngine"] = True
    specs: dict[str, dict[str, list[str]]] = {}
    # Per view, what a recording's level in the bank is multiplied by in the manifest: the bank's other events
    # (`eventsFromBank`) play on the same scale, so they keep their level against the engine
    scales: dict[str, float] = {}
    max_jump = 0.0
    # (An automatic port's: the lowest rpm a loop sounds at)
    floor: float | None = None
    for view, bank in (("int", int_bank), ("ext", ext_bank)):
        vs = spec[view]
        # `mix`: the view's mix made already (an automatic port's, auto_engine_view); `auto`: made here as the automatic
        # port reads the event (tracks that also fade over rpm or distance, loops at their own pitch), at `fixed`, with
        # one loop for the voices of one recording at one pitch
        if "mix" in vs:
            mix = vs["mix"]
        elif vs.get("auto"):
            tables = FmodEventTables(bank.bank_path, bank_volume_cap(cfg), bank.eq3_parallel)
            mix = merge_one_pitch_voices(auto_engine_view(tables, tables.event(vs["event"]), vs.get("fixed", {}),
                                                          effects=bool(spec.get("trackEffects")), bus_pitch=bool(spec.get("busPitch")),
                                                          track_db=vs.get("trackDb"), track_rpm_db=vs.get("trackRpmDb"),
                                                          pitch_st=view_pitch_st(vs),
                                                          in_step=bool(spec.get("voicesInStep")),
                                                          multi_loops=bool(spec.get("multiLoops")),
                                                          wrapped_loops=bool(spec.get("wrappedLoops")),
                                                          looped_playlists=bool(spec.get("loopedPlaylists")),
                                                          distortion=bool(spec.get("distortion")),
                                                          curves_add=bool(spec.get("effectCurvesAdd"))),
                                         join_paces=bool(spec.get("joinPaces")))
        else:
            mix = bank_engine_view(FmodEventTables(bank.bank_path, bank_volume_cap(cfg), bank.eq3_parallel), vs["event"], vs.get("fixed", {}))
        made: dict[str, list[tuple[dict[str, Any], str, np.ndarray, float]]] = {}
        fx_notes: list[str] = []
        moved = False
        for layer in ("on", "off"):
            made[layer] = []
            for rec in mix["layers"][layer]["recordings"]:
                sname, raw_x = (bank.get_whole_loop if whole else bank.get)(int(rec["sample"]))
                # `foldStereo`: the events' spatialiser plays the engine as a point source, its recordings folded to
                # the centre (the FMOD runtime's cockpit engine comes out with L = R). A view's `stereoBleed` instead
                # keeps a recording's stereo, each channel taking that share of the other, as the view's panners play
                # it (measured against the runtime: its output's level and L/R correlation both follow it)
                # (`distortion`: what the fold added to its level, its channels' own level being what the track's
                # distortion is driven by)
                unfolded = rms(raw_x)
                if "stereoBleed" in vs:
                    raw_x = stereo_bleed(raw_x, float(vs["stereoBleed"]))
                elif spec.get("foldStereo"):
                    raw_x = fold_stereo(raw_x)
                drive_db = 20.0 * float(np.log10(max(1e-9, unfolded) / max(1e-9, rms(raw_x))))
                used_samples.add(f"{view}:{sname}")
                if whole:
                    # `wholeLoops`: the recording whole, as the bank loops it: no window, no crossfade (`maxLoopS`)
                    loop = whole_loop(raw_x, max_loop_s, seam_fade_s)
                else:
                    # The loop from the opening seconds after the start offset (BANK_LOOP_FROM_S); its level the whole
                    # recording's, as FMOD loops all of it
                    first = int(len(raw_x) * rec["offsetPct"] / 100.0)
                    part = raw_x[first : first + int(BANK_LOOP_FROM_S * RATE)]
                    part = part if len(part) >= int((LOOP_S + XFADE_S + 0.05) * RATE) else raw_x
                    loop = make_seamless_loop(part, LOOP_S, XFADE_S, RATE)
                native = rms(raw_x)
                to_layer = layer
                if rec.get("fx"):
                    # `trackEffects`: the loop through its tracks' chains as heard at its typical rate; the recording's
                    # level taken through them too, so the mix keeps what the chains add
                    lo_x = float(cfg.get("idleRpm") or 0.0)
                    r_b = bake_rate(rec, lo_x, limiter)
                    baked = apply_track_effects(loop, rec["fx"], r_b, drive_db=drive_db)
                    native *= rms(baked) / max(1e-9, rms(loop))
                    if rec.get("fxThrottle") and "throttle" in rec:
                        # The chains the throttle changes: the loop's level through each step's against the held one's,
                        # in its throttle gain
                        steps = [(t, rms(apply_track_effects(loop, groups, r_b, drive_db=drive_db)) / max(1e-9, rms(baked))) for t, groups in rec["fxThrottle"]]
                        ts_fx = sorted({t for t, _g in rec["throttle"]} | {t for t, _r in steps})
                        rec = {**rec, "throttle": _thin([(t, _table_at(rec["throttle"], t) * _table_at(steps, t)) for t in ts_fx], 1e-4)}
                        fx_notes.append(f"{sname[:24]}#{rec['sample']} ({layer}): its chain over the throttle "
                                        f"{20 * np.log10(steps[0][1]):+.1f} to {20 * np.log10(steps[-1][1]):+.1f} dB")
                        # (A loop the chain now makes louder at the other end of the pedal plays in that end's layer:
                        # the CAT04's outside idle recording, 65 dB down on an overrun track, comes out +5.3 dB open)
                        t0, t1 = _table_at(rec["throttle"], 0.0), _table_at(rec["throttle"], 1.0)
                        if (layer == "on" and t1 < t0) or (layer == "off" and t0 < t1):
                            to_layer, moved = ("off" if layer == "on" else "on"), True
                            fx_notes.append(f"{sname[:24]}#{rec['sample']}: moved to the {to_layer} layer")
                    n_tracks = sum(len(copies) for _e, copies in rec["fx"])
                    fx_notes.append(f"{sname[:24]}#{rec['sample']} ({layer}, {n_tracks} track{'s' if n_tracks > 1 else ''}) "
                                    f"at rate {r_b:.2f}: {20 * np.log10(rms(baked) / max(1e-9, rms(loop))):+.1f} dB")
                    loop = baked
                made[to_layer].append((rec, sname, loop, native))
        if moved:
            # (Each layer's loops in the order of their roots, a moved one among them)
            for layer in made:
                made[layer].sort(key=lambda m: float(m[0]["root"]))
        # The on-load mix at full throttle, its power averaged from idle to the limiter (the recordings are unrelated
        # sounds: their powers add)
        own = any("throttle" in rec for layer in made.values() for rec, *_ in layer)
        if own:
            # An automatic port's loops, each with its own throttle gain: every loop at its gain at full throttle (at a
            # shut one, for an engine silent there)
            at_t = 1.0 if any(_table_at(rec["throttle"], 1.0) > 0 for layer in made.values() for rec, *_ in layer) else 0.0
            full = [(rec, native, _table_at(rec["throttle"], at_t)) for layer in made.values() for rec, _n, _l, native in layer]
        else:
            on_full = _table_at(mix["layers"]["on"]["throttleGain"], 1.0)
            # (A bank whose engine has no on-load layer: its overrun, at a shut throttle)
            level_layer, level_at = ("on", on_full) if made["on"] else ("off", _table_at(mix["layers"]["off"]["throttleGain"], 0.0))
            full = [(rec, native, level_at) for rec, _n, _l, native in made[level_layer]]
        idle = float(cfg.get("idleRpm") or min(rec["root"] for rec, *_ in full))
        grid = np.arange(idle, limiter + 1.0, 250.0)
        power = [sum((native * _table_at(rec["gain"], r) * at) ** 2 for rec, native, at in full) for r in grid]
        scale = BANK_MIX_RMS / max(1e-9, float(np.sqrt(np.mean(power))))
        # `levelDb`: the whole bank (engine and, through `scales`, its other events) moved by this much, its balance kept:
        # a bank whose class plays louder than the common level
        if spec.get("levelDb"):
            scale *= 10.0 ** (float(spec["levelDb"]) / 20.0)
        scales[view] = scale
        specs[view] = {}
        files: set[str] = set()
        for layer in ("on", "off"):
            specs[view][layer] = []
            for rec, sname, loop, native in made[layer]:
                # (A whole recording only scaled, its peaks under the ceiling: its table carries the level)
                loop = scale_under_peak(loop, BANK_MIX_FILE_RMS) if whole else level_signal(loop, BANK_MIX_FILE_RMS)
                k = scale * native / max(1e-9, rms(loop))
                max_jump = max(max_jump, float(np.max(np.abs(loop[0] - loop[-1]))))
                root = round(float(rec["root"]), 1)
                fn = f"engine_{view}_{layer}_{int(round(root))}.ogg"
                # (Two roots half an rpm apart, an automatic port's: a file each)
                n = 2
                while fn in files:
                    fn = f"engine_{view}_{layer}_{int(round(root))}_{n}.ogg"
                    n += 1
                files.add(fn)
                ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
                manifest["engine"][view].append(
                    {
                        "file": fn,
                        "fsbName": sname,
                        "layer": layer,
                        "rpm": int(root) if root == int(root) else root,
                        "channels": ch,
                        "rms": round(rms(loop), 4),
                        "gain": [[round(x, 1), round(g * k, 5)] for x, g in rec["gain"]],
                        # An automatic port's: the loop's own gain over the throttle, and its playback rate over rpm
                        # where rpm / key would not give it (a pitch curve, a loop that does not follow the revs)
                        **({"throttle": [[round(t, 4), round(g, 5)] for t, g in rec["throttle"]]} if "throttle" in rec else {}),
                        **({"rate": [[round(x, 1), round(r, 5)] for x, r in rec["rate"]]} if "rate" in rec else {}),
                    }
                )
                if own:
                    heard = [x for x, g in rec["gain"] if g > 1e-6]
                    if heard:
                        floor = min(floor, heard[0]) if floor is not None else heard[0]
                specs[view][layer].append(f"{sname}#{rec['sample']}")
        # The highest recording last (the derived one-shots take it)
        for layer in ("on", "off"):
            pairs = sorted(zip([r["root"] for r, *_ in made[layer]], specs[view][layer]))
            specs[view][layer] = [s for _, s in pairs]
        # `rpmShots` (an automatic view's): the event's one-shots on its rpm sheet, each started by the player as the revs
        # enter its range, on the view's scale (its gain plays the recording at its level in the event); the recording as
        # it is, through its tracks' effects (`trackEffects`), heard near its own pitch (it starts there).
        # `rpmShotDelayS`: how long after the revs enter the runtime starts it (measured: the runtime starts the
        # instruments an rpm sheet triggers later than a parameter's volume change takes effect; not in the bank's data)
        shot_notes: list[str] = []
        if spec.get("rpmShots") and vs.get("auto"):
            shots, shot_notes = engine_rpm_shots(tables, tables.event(vs["event"]), vs.get("fixed", {}),
                                                 bus_pitch=bool(spec.get("busPitch")), track_db=vs.get("trackDb"),
                                                 track_rpm_db=vs.get("trackRpmDb"),
                                                 pitch_st=view_pitch_st(vs))
            for n, sh in enumerate(sorted(shots, key=lambda s: s["range"][1]), start=1):
                sname, raw = bank.get(int(sh["sample"]))
                if "stereoBleed" in vs:
                    raw = stereo_bleed(raw, float(vs["stereoBleed"]))
                elif spec.get("foldStereo"):
                    raw = fold_stereo(raw)
                if spec.get("trackEffects") and sh["fx"]:
                    padded = np.concatenate([ensure_2d(raw), np.zeros((RATE, ensure_2d(raw).shape[1]), np.float32)])
                    raw = apply_track_effects(padded, [(1.0, [(1.0, sh["fx"])])], 1.0)
                used_samples.add(f"{view}:{sname}")
                clip = prepare_oneshot(raw, trim_onset=False)
                c = float(np.abs(clip).max()) / max(1e-9, float(np.abs(ensure_2d(raw)).max()))
                fn = f"rpmshot_{view}_{n}.ogg"
                ch = encode_ogg(ffmpeg, clip, out_dir / fn, quality=4)
                lo, hi = sh["range"]
                manifest.setdefault("rpmShots", {}).setdefault(view, []).append({
                    "file": fn, "fsbName": sname, "channels": ch, "seconds": round(len(clip) / RATE, 3),
                    "rpm": round(sh["root"], 1), "range": [round(lo, 1), None if not np.isfinite(hi) else round(hi, 1)],
                    "gain": [[round(x, 1), round(g * scale / c, 6)] for x, g in sh["gain"]],
                    "throttle": [[round(t, 4), round(g, 5)] for t, g in sh["throttle"]],
                    **({"delayS": round(float(spec["rpmShotDelayS"]), 3)} if spec.get("rpmShotDelayS") else {}),
                })
            shot_notes = [f"{len(shots)} one-shot(s) on the rpm sheet ported"] + shot_notes
        tg = {layer: [[round(t, 4), round(g, 5)] for t, g in mix["layers"][layer]["throttleGain"]] for layer in ("on", "off")}
        manifest["throttleGain"][view] = tg
        # The blend that one sin/cos pair would give: atan2 of the two gains, rising from [0, 0] to [1, 1] (an automatic
        # port's layers' gains are flat: its loops' own throttle gains as they add up per layer, `blend`)
        tb = {layer: mix["layers"][layer].get("blend", tg[layer]) for layer in ("on", "off")}
        ts = sorted({p[0] for layer in tb.values() for p in layer})
        onness = [float(np.arctan2(_table_at(tb["on"], t), _table_at(tb["off"], t)) / (np.pi / 2)) for t in ts]
        onness = list(np.maximum.accumulate(np.clip(onness, 0.0, 1.0)))
        onness[0], onness[-1] = 0.0, 1.0
        curve = [[0.0, 0.0]] + [[round(t, 4), round(o, 4)] for t, o in zip(ts[1:-1], onness[1:-1])] + [[1.0, 1.0]]
        manifest["throttleCurve"][view] = curve
        print(
            f"[port_ac_bank] {view}: {vs['event']} at {vs.get('fixed', {})}: master {mix['masterDb']:+.1f} dB, "
            f"{sum(len(m) for m in made.values())} recordings, {len(mix['silent'])} instruments silent there, scale {scale:.3f}"
            + "".join(f"\n  master effect not applied: {n}" for n in mix["effectsNotApplied"])
            + "".join(f"\n  {what}: {', '.join(items)}" for what, items in mix.get("notes", {}).items() if items and what != "silent")
            + "".join(f"\n  rpmShots: {n}" for n in shot_notes)
            + "".join(f"\n  track effects: {n}" for n in fx_notes),
            file=sys.stderr,
        )
    if floor is not None:
        # The player's revs go no lower than 0.75 of the lowest key; an automatic port's keys are the bank's roots, as far
        # above where its loops play as an idle loop recorded at 2000 rpm: its revs go as low as its loops sound
        manifest["rpmFloor"] = max(100, int(floor))
    # `ext.front`: the outside heard from ahead of the car as well. engine_ext's tracks are a rear set, full at the cone
    # angle the view is held at (0: behind the car), and a front set, full at 120 degrees and over; at `front` (the
    # front's own angle) the front set's recordings are ported on the outside scale as `engineFront`, and `cone` gives
    # each set's gain over the cone angle (its tracks' cone curves, against the angle it was ported at) and the master's
    # cone low-pass (Hz), so a listener anywhere round the car hears the two sets as the event mixes them
    front = spec["ext"].get("front")
    if front:
        bank = ext_bank
        tables = FmodEventTables(bank.bank_path, bank_volume_cap(cfg), bank.eq3_parallel)
        mix = bank_engine_view(tables, spec["ext"]["event"], front)
        angle_param = "Event Cone Angle"
        manifest["engineFront"] = []
        for layer in ("on", "off"):
            for rec in mix["layers"][layer]["recordings"]:
                sname, raw_x = (bank.get_whole_loop if whole else bank.get)(int(rec["sample"]))
                if spec.get("foldStereo"):
                    raw_x = fold_stereo(raw_x)
                used_samples.add(f"extFront:{sname}")
                if whole:
                    loop = scale_under_peak(ensure_2d(raw_x).copy(), BANK_MIX_FILE_RMS)
                else:
                    first = int(len(raw_x) * rec["offsetPct"] / 100.0)
                    part = raw_x[first : first + int(BANK_LOOP_FROM_S * RATE)]
                    part = part if len(part) >= int((LOOP_S + XFADE_S + 0.05) * RATE) else raw_x
                    loop = level_signal(make_seamless_loop(part, LOOP_S, XFADE_S, RATE), BANK_MIX_FILE_RMS)
                k = scales["ext"] * rms(raw_x) / max(1e-9, rms(loop))
                root = round(float(rec["root"]), 1)
                fn = f"engine_extFront_{layer}_{int(round(root))}.ogg"
                ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
                manifest["engineFront"].append({
                    "file": fn, "fsbName": sname, "layer": layer, "rpm": int(root) if root == int(root) else root, "channels": ch,
                    "rms": round(rms(loop), 4), "gain": [[round(x, 1), round(g * k, 5)] for x, g in rec["gain"]],
                })
        ev_master = tables.events[tables.event(spec["ext"]["event"])]["master"]
        sets: dict[str, list[tuple[float, float, float]]] = {}
        curve_of: dict[str, tuple[bytes, bytes]] = {}
        for bus in tables.buses.values():
            if bus["out"] != ev_master:
                continue
            for pr in bus["props"]:
                for c in pr["ctrls"]:
                    ct = tables.ctrls[c]
                    if pr["prop"] == 0 and tables.param_name(ct["param"]) == angle_param:
                        pts = tables.curves[ct["curve"]]
                        name = "rear" if pts[0][1] > pts[-1][1] else "front"
                        sets.setdefault(name, pts)
                        curve_of[name] = (pr["map"], ct["curve"])
        if set(sets) != {"rear", "front"}:
            raise ValueError(f"{spec['ext']['event']}: no rear and front track sets on the cone angle")
        ref = {"rear": float(spec["ext"].get("fixed", {}).get(angle_param, 0.0)), "front": float(front[angle_param])}

        def set_db(name: str, a: float) -> float:
            mp, cv = curve_of[name]
            return fmod_map(tables.maps[mp], fmod_curve_at(tables.curves[cv], tables.curve_kinds[cv], a))

        angles = _curve_grid(0.0, 180.0, [p for pts in sets.values() for p in pts])
        manifest["cone"] = {
            name: [[round(a, 2), round(_db_to_gain(set_db(name, a) - set_db(name, ref[name])), 5)] for a in angles] for name in ("rear", "front")
        }
        manifest["throttleGainFront"] = {
            layer: [[round(t, 4), round(g, 5)] for t, g in mix["layers"][layer]["throttleGain"]] for layer in ("on", "off")
        }
        # The master's cone low-pass (a DSP of type 3, its parameter 0 the cutoff through its Hz map)
        lp = []
        for fx_guid in tables.buses[ev_master]["effects"]:
            fx = tables.effects.get(fx_guid)
            for pr in fx["props"] if fx and fx["dsp"] == 3 else []:
                for c in pr["ctrls"]:
                    ct = tables.ctrls[c]
                    if tables.param_name(ct["param"]) == angle_param:
                        pts = tables.curves[ct["curve"]]
                        a_grid = _curve_grid(0.0, 180.0, pts)
                        lp = [[round(a, 2), round(fmod_map(tables.maps[pr["map"]], fmod_curve_at(pts, tables.curve_kinds[ct["curve"]], a)), 1)] for a in a_grid]
        if lp:
            manifest["cone"]["lowpassHz"] = lp
        print(f"[port_ac_bank] extFront: {spec['ext']['event']} at {front}: {len(manifest['engineFront'])} recordings", file=sys.stderr)
    if spec.get("level"):
        level_engine(manifest, spec["level"], limiter)
    for lift in spec.get("raise", []):
        raise_layer(manifest, lift)
    roots = {e["fsbName"]: float(e["rpm"]) for e in manifest["engine"]["int"]}
    return {"specs": specs, "maxBoundaryJump": max_jump, "roots": roots, "scales": scales}


def raise_layer(manifest: dict[str, Any], spec: dict[str, Any]) -> None:
    """
    `engineFromBank.raise`: a view and layer's loops `db` louder up to `toRpm`, fading to none at `fadeRpm`, where a bank
    brought down by `levelDb` leaves them under the sound suite's floor (the MP4-13's outside overrun at its idle)
    """
    to, fade = float(spec["toRpm"]), float(spec["fadeRpm"])
    for e in manifest["engine"][spec["view"]]:
        if e["layer"] != spec["layer"] or not any(g > 0 and x < fade for x, g in e["gain"]):
            continue
        at = sorted({float(x) for x, _ in e["gain"]} | set(np.arange(to, fade + 1.0, 50.0).tolist()))
        share = np.clip((fade - np.array(at)) / (fade - to), 0.0, 1.0)
        e["gain"] = [[round(x, 1), round(_table_at(e["gain"], x) * 10 ** (float(spec["db"]) * w / 20), 5)] for x, w in zip(at, share)]


def level_engine(manifest: dict[str, Any], level: dict[str, Any], limiter: float) -> None:
    """
    `engineFromBank.level`: one view's loops brought to a level that climbs smoothly with the revs, where the source's own
    mix jumps (the FR3.5's cockpit, 8 dB louder over 300 rpm near the top). Only the loops' gains over rpm change.

    `view`; the on-load loops at full throttle keep their level below `fromRpm`, then climb `riseDb` to the limiter; the
    whole view moves by `gainDb`; the overrun's loops at a shut throttle stay at least `offUnderDb` under the on-load
    ones and climb no more than `offDbPer300` a 300 rpm. `crossfades`: [low, high, from, to] widens the handover between
    two on-load loops (by their rpm) to an equal-power fade from `from` to `to` rpm
    """
    view = level["view"]
    entries = manifest["engine"][view]
    start, rise, shift_db = float(level["fromRpm"]), float(level["riseDb"]), float(level.get("gainDb", 0.0))
    grid = sorted({float(r) for r in range(0, 20001, 100)} | {start, limiter})
    gain = [np.array([_table_at(e["gain"], r) for r in grid]) for e in entries]
    x = np.array(grid)

    def loop(rpm: float) -> int:
        return next(i for i, e in enumerate(entries) if e["layer"] == "on" and e["rpm"] == rpm)

    for low, high, a, b in level.get("crossfades", []):
        lo, hi = loop(low), loop(high)
        ref = float(np.interp(a, x, gain[lo])) * entries[lo]["rms"]
        f = np.clip((x - a) / (b - a), 0.0, 1.0) * np.pi / 2
        gain[lo] = np.where(x < a, gain[lo], ref / entries[lo]["rms"] * np.cos(f))
        gain[lo][x >= b] = 0.0
        gain[hi] = np.where(x < a, 0.0, ref / entries[hi]["rms"] * np.sin(f))

    def heard(layer: str) -> tuple[list[int], np.ndarray]:
        """A layer's loops and its level over the grid (dB) at its own end of the pedal"""
        t = 1.0 if layer == "on" else 0.0
        mine = [i for i, e in enumerate(entries) if e["layer"] == layer]
        of_layer = manifest["throttleGain"][view][layer]
        power = sum((entries[i]["rms"] * gain[i] * _table_at(entries[i].get("throttle") or [[0, 1]], t) * _table_at(of_layer, t)) ** 2 for i in mine)
        return mine, 10 * np.log10(power + 1e-12)

    on, on_now = heard("on")
    below = float(np.interp(start, x, on_now))
    on_want = np.where(x < start, on_now, below + rise * np.clip((x - start) / (limiter - start), 0.0, 1.0)) + shift_db
    off, off_now = heard("off")
    off_want = np.minimum(off_now + shift_db, on_want - float(level["offUnderDb"]))
    slope = float(level["offDbPer300"]) / 300.0
    for i in range(len(grid) - 2, -1, -1):
        off_want[i] = max(off_want[i], off_want[i + 1] - slope * (grid[i + 1] - grid[i]))
    for mine, now, want in ((on, on_now, on_want), (off, off_now, off_want)):
        # (where a layer is silent there is nothing to move)
        g = np.where(now > -100, 10 ** ((want - now) / 20), 1.0)
        for i in mine:
            entries[i]["gain"] = [[round(r, 1), round(float(v), 5)] for r, v in zip(grid, gain[i] * g)]


# ---------------------------------------------------------------------------------------------------------------------
# The bank's other events (`eventsFromBank`), read from the same tables as its engine: the transmission, the gear
# changes, the backfires, the skids, the traction control's cut, the wind, the tyres rolling and the bodywork, each at
# its own pitch and curves and at its own level against the engine (on the view's engine scale). An instrument's level is
# its own volume (counted twice, as on the engine's sheet) and its volume curves, plus every bus's from its track up to
# the event's master, a bus's curves replacing its own volume. A stereo recording is heard folded to the centre
# ((L + R) / sqrt 2: the events' spatialiser plays a point source), and what each event's spatialiser does beyond that
# at the reference listener is `spatialDb` (measured with the FMOD runtime). Pitches are in semitones
# ---------------------------------------------------------------------------------------------------------------------


def _db_to_gain(db: float) -> float:
    return 0.0 if db <= -79.9 else float(10.0 ** (db / 20.0))


def event_instruments(tables: FmodEventTables, name: str) -> list[dict[str, Any]]:
    """An event's instruments (single recordings and multi instruments, on its timeline or on a parameter sheet), each
    with its buses from its track up to the event's master (`chain`) and its sheet (parameter, start, end) or None"""
    ev_guid = tables.event(name)
    master = tables.events[ev_guid]["master"]

    def chain(bus: bytes) -> list[dict[str, Any]] | None:
        out, g = [], bus
        for _ in range(8):
            if g not in tables.buses:
                return None
            out.append(tables.buses[g])
            if g == master:
                return out
            g = tables.buses[g]["out"]
        return None

    sheet_of: dict[bytes, tuple[str, float, float]] = {}
    for sh in tables.sheets:
        if sh["event"] == ev_guid:
            pmax = tables.params[sh["param"]]["max"]
            for inst_guid, start, length in sh["entries"]:
                end = start + length
                # A range that runs to the parameter's end is open there
                sheet_of[inst_guid] = (tables.param_name(sh["param"]), start, float("inf") if end >= pmax - 0.01 else end)
    in_playlists = {g for inst in tables.insts.values() for g in inst["playlist"]}
    out = []
    for g, inst in tables.insts.items():
        c = chain(inst["bus"])
        if c is None or g in in_playlists:
            continue
        out.append({**inst, "guid": g, "chain": c, "sheet": sheet_of.get(g)})
    return out


def _auto_db(tables: FmodEventTables, obj: dict[str, Any], values: dict[str, float]) -> float | None:
    """An object's volume automation (prop 0) at these values, its curves mapped to dB and summed (held at the tables'
    `volume_cap_db`); None when it has none. Curves on the event's timeline (no parameter: the stock backfire track has
    one) are left out, as the runtime playing the bank does"""
    db, found = 0.0, False
    for pr in obj["props"]:
        if pr["prop"] != 0:
            continue
        for c in pr["ctrls"]:
            ct = tables.ctrls[c]
            if ct["param"] not in tables.params:
                continue
            pname = tables.param_name(ct["param"])
            if pname not in values:
                raise ValueError(f"a volume curve on parameter {pname!r}, which the config does not set")
            db += fmod_map(tables.maps[pr["map"]], fmod_curve_at(tables.curves[ct["curve"]], tables.curve_kinds[ct["curve"]], values[pname]))
            found = True
    if found and tables.volume_cap_db is not None:
        db = min(db, tables.volume_cap_db)
    return db if found else None


def instrument_level_db(tables: FmodEventTables, inst: dict[str, Any], values: dict[str, float]) -> float:
    """An instrument's level as its event plays it at these parameter values (dB), its fades included. Its own volume
    counts twice and its volume curves add to it (measured: the transmission's -6 dB instrument under a 0 dB curve
    plays at -12 dB); a bus's curves replace its own volume"""
    own = _auto_db(tables, inst, values)
    db = tables.inst_volume_db(inst) + (own or 0.0)
    for bus in inst["chain"]:
        auto = _auto_db(tables, bus, values)
        db += auto if auto is not None else bus["volumeDb"]
    if inst["sheet"] and any(pr["prop"] == 4 and pr["ctrls"] for pr in inst["props"]):
        fade = tables.fade(inst, inst["sheet"][0], values[inst["sheet"][0]])
        db += 20.0 * np.log10(fade) if fade > 1e-6 else -80.0
    return max(-80.0, db)


def instrument_pitch_st(tables: FmodEventTables, inst: dict[str, Any], values: dict[str, float]) -> float:
    """An instrument's pitch (semitones): its own, and the pitch curves (prop 1) on it and its buses"""
    st = inst["pitch"]
    for obj in [inst] + inst["chain"]:
        for pr in obj["props"]:
            if pr["prop"] != 1:
                continue
            for c in pr["ctrls"]:
                ct = tables.ctrls[c]
                st += fmod_map(tables.maps[pr["map"]], fmod_curve_at(tables.curves[ct["curve"]], tables.curve_kinds[ct["curve"]], values[tables.param_name(ct["param"])]))
    return st


def instrument_pitch_jitter_st(tables: FmodEventTables, inst: dict[str, Any]) -> float:
    """The widest random pitch modulator (prop 1) on an instrument or its buses (semitones either way), 0 for none. A
    random modulator's body: u32 1, u32 1, u16 8, then its lowest and highest offset (f32)"""
    jitter = 0.0
    for obj in [inst] + inst["chain"]:
        for pr in obj["props"]:
            if pr["prop"] != 1:
                continue
            for m in pr["mods"]:
                d = tables.mods.get(m, b"")
                if len(d) >= 18 and struct.unpack_from("<I", d, 0)[0] == 1:
                    lo, hi = struct.unpack_from("<ff", d, 10)
                    jitter = max(jitter, abs(lo), abs(hi))
    return jitter


def instrument_attack(tables: FmodEventTables, inst: dict[str, Any]) -> tuple[float, float] | None:
    """An AHDSR modulator on the volume (prop 0) of an instrument or its buses: (its starting level in dB, its attack in
    s), None for none. Its body: u32 0, u32 0, u16, then f32 starting level, two f32, f32 attack, f32 hold, f32 decay,
    f32 release (the stock outside backfire: -42 dB over 0.05 s, which the runtime's output fits best)"""
    for obj in [inst] + inst["chain"]:
        for pr in obj["props"]:
            if pr["prop"] != 0:
                continue
            for m in pr["mods"]:
                d = tables.mods.get(m, b"")
                if len(d) >= 26 and struct.unpack_from("<I", d, 0)[0] == 0:
                    start_db, attack = struct.unpack_from("<f", d, 10)[0], struct.unpack_from("<f", d, 22)[0]
                    if attack > 0:
                        return float(start_db), float(attack)
    return None


def _on_sheet(inst: dict[str, Any], values: dict[str, float]) -> bool:
    if inst["sheet"] is None:
        return True
    pname, start, end = inst["sheet"]
    return start <= values[pname] < end


def _curve_points(tables: FmodEventTables, inst: dict[str, Any], param: str) -> list[tuple[float, float, float]]:
    """Every point of the curves on `param`, on the instrument and its buses, volume and pitch alike"""
    return [
        p
        for obj in [inst] + inst["chain"]
        for pr in obj["props"]
        for c in pr["ctrls"]
        if tables.ctrls[c]["param"] in tables.params and tables.param_name(tables.ctrls[c]["param"]) == param
        for p in tables.curves[tables.ctrls[c]["curve"]]
    ]


def port_events_from_bank(
    cfg: dict[str, Any], out_dir: Path, bank: LazyBank, ffmpeg: str, manifest: dict[str, Any], scales: dict[str, float],
    used_samples: set[str],
) -> None:
    """
    The bank's other events as it plays them (`eventsFromBank`), on the engine's scale per view (`scales`, from
    port_engine_from_bank): a level x in the bank plays at scales[view] * x, as the engine's recordings do. Each section
    names its event(s); "ext" levels also take the event's loss at the chase camera's distance (`outsideDb`, measured
    with the runtime: the engine loses nothing there). The car's sounds.ini values come in `soundsIni`.

    - transmission: its one recording, pitched by road speed (`drivetrainSpeed` its root), a `gain` table over speed and
      `transmissionMix` (the throttle's gain on it, the view's scale). An event that picks among several recordings by
      speed (each on its own range of the speed sheet), or one ported with `trackEffects`: a loop per recording, each
      with its `gain` table over speed (silent off its range) and its playback `rate` over speed (speed / root)
    - gear: per view an up-shift and a down-shift one-shot (the event's `state` parameter: 1 up, 0 down) at their own
      pitch (`rate`) and level (`gain`); a multi instrument's recordings each a one-shot of the role; recordings the
      change starts together, over at most one multi instrument, mixed into one one-shot per pick (`layered_oneshot`). A view the section
      leaves out has none (a bank whose outside gear event is empty: list it under `silent`)
    - trackEffects: the transmission's, gears' and backfires' recordings through their tracks' effect chains (EQ, reverb;
      apply_track_effects) as the recordings are, unpitched: the runtime's level through a transmission's chains does not
      follow the rate it plays the recording at (measured on the BMW M6 GT3's five, at every speed)
    - deriveLimiter: the limiter one-shot is still derived from the engine (the source's game fires its limiter event
      once per cut, not as an event this port plays)
    - limiter: per view the limiter event's one recording, a `limiter_<view>` one-shot at its level and pitch at the
      cut's start (`decay` 0), from its start offset; the player plays it each time the revs reach the limiter
    - backfire: the multi instruments' recordings per view, with `backfire` (the sounds.ini trigger, the throttle's gain
      on the event, the chance it plays, the random pitch)
    - skid, tractionControl: loops per view at their pitch and level (sounds.ini MIX_VOLUME on the skid), the cut's
      release from the event's `decay` curve; a skid or a cut with its own `trackEffects` through its tracks' chains
      (the cut then a loop per view, `views`); a skid whose timeline loops several recordings together, one loop of
      their mix
    - wind, tyreRolling, bodywork: one loop each, with `gain` and `rate` tables over road speed (the suspension's travel
      speed for the bodywork)
    - turbo: its looping recording(s) with `gain`, `rate` (and `throttle`) tables over the event's boost parameter and
      `turboMix` (the view's scale, the parameter's top); its blow-off multi instrument on the boost sheet as
      `blowoff_<view>` one-shots, played as the boost falls under `turboMix.bovBelow` (`bovDb`: dB on them alone).
      `timelineLoop`: the event loops its one recording on its timeline (the instrument itself plays once), so it is
      ported as a loop. `bovFrom`: a bank whose blow-off is a one-shot on each engine event's `bov` sheet instead (per
      view the event, and `below`: the boost the player fires it under, as the bank's `bov` parameter is not the
      player's boost)
    - silent: events that must play nothing (the port stops if one does), listed as `silentEvents` (with a view's gear
      change its gear event leaves silent, e.g. `gear_down_ext`, and `transmission` when the bank has no such event)
    - muted: events the car leaves out by choice although the bank sounds them (only `wind` for now): nothing is ported
      for them, and they are listed in `silentEvents` too, so the game's own layer in their place stays quiet as well
      (CarAudio's procedural wind)
    """
    spec = cfg["eventsFromBank"]
    ini = cfg.get("soundsIni", {})
    tables = FmodEventTables(bank.bank_path, bank_volume_cap(cfg), bank.eq3_parallel)
    outside_db = spec.get("outsideDb", {})
    spatial_db = spec.get("spatialDb", {})
    engine_events = {v: cfg["engineFromBank"][v]["event"] for v in ("int", "ext")}
    lin = _db_to_gain
    raw_bank = bank

    class Folded:
        """The bank's recordings folded to the centre (fold_stereo), as the events' spatialiser plays them"""

        bank_path = raw_bank.bank_path

        @staticmethod
        def get(idx: int) -> tuple[str, np.ndarray]:
            name, x = raw_bank.get(idx)
            return name, fold_stereo(x)

        @staticmethod
        def get_whole_loop(idx: int) -> tuple[str, np.ndarray]:
            name, x = raw_bank.get_whole_loop(idx)
            return name, fold_stereo(x)

    bank = Folded()

    def at_view(view: str, event: str, db: float) -> float:
        # Against the view's engine: what each one's spatialiser adds at the reference listener, and outside the loss
        # at the chase camera's distance
        rel = spatial_db.get(event, 0.0) - spatial_db.get(engine_events[view], 0.0)
        return scales[view] * lin(db + rel + (outside_db.get(event, 0.0) if view == "ext" else 0.0))

    def wav_of(inst: dict[str, Any]) -> int:
        return int(tables.wav_index[inst["wav"]])

    def sounding(insts: list[dict[str, Any]], values: dict[str, float]) -> list[dict[str, Any]]:
        return [i for i in insts if _on_sheet(i, values) and instrument_level_db(tables, i, values) > -60.0]

    # `wholeLoops` (engineFromBank's): a looping recording of its own (a skid, the traction control's cut) whole, as
    # the bank loops it
    whole = bool(cfg.get("engineFromBank", {}).get("wholeLoops"))

    def loop_file(fn: str, x: np.ndarray, as_built: bool = False) -> tuple[np.ndarray, int]:
        loop = (scale_under_peak(ensure_2d(x).copy(), BANK_MIX_FILE_RMS) if as_built
                else level_signal(make_seamless_loop(x, LOOP_S, XFADE_S, RATE), BANK_MIX_FILE_RMS))
        return loop, encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)

    # `trackEffects`: the effect chains of an instrument's tracks, up to the event's master
    track_fx = bool(spec.get("trackEffects"))

    def fx_of(inst: dict[str, Any], values: dict[str, float]) -> list[dict[str, Any]]:
        return chain_effects(tables, inst["chain"], values) if track_fx else []

    def oneshot(role: str, idx: int, gain_at_raw: float, rate: float, n: int | None = None, attack: tuple[float, float] | None = None,
                stages: list[dict[str, Any]] | None = None, start_pct: float = 0.0,
                envelope: list[tuple[float, float]] | None = None) -> dict[str, Any]:
        """A one-shot cut from recording `idx`, its `gain` what plays the recording at `gain_at_raw` of its own level;
        `attack` (instrument_attack) shapes its start as the event does, from the recording's first sample; `stages`:
        its tracks' effects, run over the recording as it is (with a second of silence after it for a reverb's tail);
        `start_pct`: the instrument's start offset, the share of the recording it skips; `envelope`: (s, gain) points
        over the recording from its start, the clip ending where they fall under -60 dB"""
        sname, raw = bank.get(idx)
        used_samples.add(f"oneshot:{sname}")
        if start_pct > 0.0:
            raw = raw[int(len(raw) * start_pct / 100.0):]
        if envelope:
            t = np.arange(len(raw), dtype=np.float32) / RATE
            g = np.interp(t, [p[0] for p in envelope], [p[1] for p in envelope]).astype(np.float32)
            heard = np.where(g >= 1e-3)[0]
            end = int(heard[-1]) + 1 if len(heard) else 1
            raw = (ensure_2d(raw) * g[:, None])[:end]
        if attack:
            start_db, attack_s = attack
            t = np.arange(len(raw), dtype=np.float32) / RATE
            raw = raw * (10.0 ** (np.minimum(0.0, start_db * (1.0 - t / attack_s)) / 20.0)).astype(np.float32)[:, None]
        if stages:
            padded = np.concatenate([ensure_2d(raw), np.zeros((RATE, ensure_2d(raw).shape[1]), np.float32)])
            raw = apply_track_effects(padded, [(1.0, [(1.0, stages)])], 1.0)
        clip = prepare_oneshot(raw)
        # prepare_oneshot trims and scales to its peak: playing the clip at `gain` is the raw recording at gain_at_raw
        c = float(np.abs(clip).max()) / max(1e-9, float(np.abs(ensure_2d(raw)).max()))
        fn = f"oneshot_{role}{'' if n is None else f'_{n}'}.ogg"
        ch = encode_ogg(ffmpeg, clip, out_dir / fn, quality=4)
        return {
            "file": fn, "fsbName": sname, "role": role, "channels": ch, "seconds": round(len(clip) / RATE, 3),
            "peak": round(float(np.abs(clip).max()), 3), "gain": round(gain_at_raw / c, 6), "rate": round(rate, 5),
        }

    def layer(idx: int, rate: float, stages: list[dict[str, Any]] | None, start_pct: float = 0.0) -> tuple[str, np.ndarray]:
        """One recording of a layered one-shot as the runtime starts it: from its start offset (the share of the recording
        it skips), through its tracks' effects (with a second of silence after it for a reverb's tail), at its playback
        rate; its level is the caller's"""
        sname, raw = bank.get(idx)
        used_samples.add(f"oneshot:{sname}")
        x = ensure_2d(raw)
        if start_pct > 0.0:
            x = x[int(len(x) * start_pct / 100.0):]
        if stages:
            x = apply_track_effects(np.concatenate([x, np.zeros((RATE, x.shape[1]), np.float32)]), [(1.0, [(1.0, stages)])], 1.0)
        return sname, ensure_2d(pitch_resample(ensure_2d(x), rate, 1.0, (0.25, 4.0)))

    def layered_oneshot(role: str, parts: list[np.ndarray], fsb_name: str, gain_at_raw: float, n: int | None = None) -> dict[str, Any]:
        """One one-shot of recordings a change starts together (each a `layer` at its level), summed as the runtime sums
        them, a mono one over both channels of a stereo one. Played at rate 1, its `gain` what plays the mix at
        `gain_at_raw`"""
        ch = max(x.shape[1] for x in parts)
        mix = np.zeros((max(len(x) for x in parts), ch), np.float32)
        for x in parts:
            mix[: len(x)] += x if x.shape[1] == ch else np.repeat(x, ch // x.shape[1], axis=1)
        clip = prepare_oneshot(mix)
        c = float(np.abs(clip).max()) / max(1e-9, float(np.abs(mix).max()))
        fn = f"oneshot_{role}{'' if n is None else f'_{n}'}.ogg"
        out_ch = encode_ogg(ffmpeg, clip, out_dir / fn, quality=4)
        return {
            "file": fn, "fsbName": fsb_name, "role": role, "channels": out_ch, "seconds": round(len(clip) / RATE, 3),
            "peak": round(float(np.abs(clip).max()), 3), "gain": round(gain_at_raw / c, 6), "rate": 1.0,
        }

    def port_transmission_recordings(tr: dict[str, Any], insts: list[dict[str, Any]]) -> None:
        """The transmission as an event that picks its recording by speed: a loop per recording, each silent off its
        range of the speed sheet, at its gain over speed there and its playback rate (speed / its root, its pitch
        counted in); with `trackEffects` each through its tracks' chains. The throttle's curve, the same on every
        recording, is `transmissionMix.throttleGain`"""
        speed = tr.get("speedParam", "drivetrain_speed")
        speed_max = next(p["max"] for p in tables.params.values() if p["name"] == speed)
        full = {"throttle": 1.0}
        entries: list[dict[str, Any]] = []
        throttle_gain: list[list[float]] | None = None
        for n, inst in enumerate(sorted(insts, key=lambda i: (i["sheet"] or ("", 0.0))[1]), start=1):
            if not inst["sheet"] or inst["sheet"][0] != speed or tables.param_name(inst["autopitchParam"]) != speed:
                raise ValueError(f"{tr['event']}: a recording not on the {speed!r} sheet, pitched by it")
            _p, lo, hi = inst["sheet"]
            hi = min(hi, speed_max)
            # The speed at which it plays at its own pitch (its autopitch root, its pitch counted in)
            root = float(inst["root"]) * 2.0 ** (-instrument_pitch_st(tables, inst, {speed: max(lo, 1.0), **full}) / 12.0)
            inside = 0.5 * (lo + hi)
            ts = _curve_grid(0.0, 1.0, _curve_points(tables, inst, "throttle") or [(0.0, 0, 0), (1.0, 0, 0)])
            tg = [[round(t, 4), round(lin(instrument_level_db(tables, inst, {speed: inside, "throttle": t}) - instrument_level_db(tables, inst, {speed: inside, **full})), 5)] for t in ts]
            if throttle_gain is not None and tg != throttle_gain:
                raise ValueError(f"{tr['event']}: its recordings' throttle curves differ")
            throttle_gain = tg
            # Its gain over speed: its curves inside its range, nothing outside (a range's end is its first speed out)
            xs = sorted({x for x in _curve_grid(lo, hi, _curve_points(tables, inst, speed) or [(lo, 0, 0), (hi, 0, 0)]) if lo <= x < hi}
                        | {float(x) for x in np.linspace(lo, hi, 17)[:-1]} | {lo, max(lo, hi - 0.01)} | ({lo - 0.01} if lo > 0 else set()) | ({hi} if hi < speed_max else set()))
            level = {x: lin(instrument_level_db(tables, inst, {speed: x, **full})) if lo <= x < hi else 0.0 for x in xs}
            sname, raw = bank.get(wav_of(inst))
            used_samples.add(f"trans:{sname}")
            loop = make_seamless_loop(raw, LOOP_S, XFADE_S, RATE)
            native = rms(raw)
            stages = fx_of(inst, {speed: inside, **full})
            if stages:
                # Its tracks' chains on the recording as it is: the runtime's level through them does not follow the
                # rate it plays at (measured on this event: every recording at every speed within 0.6 dB of one offset)
                baked = apply_track_effects(loop, [(1.0, [(1.0, stages)])], 1.0)
                native *= rms(baked) / max(1e-9, rms(loop))
                loop = baked
            fn = f"transmission_{n}.ogg"
            loop = level_signal(loop, BANK_MIX_FILE_RMS)
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
            k = native / max(1e-9, rms(loop))
            entries.append({
                "file": fn, "fsbName": sname, "layer": "on", "drivetrainSpeed": round(inside, 1), "channels": ch,
                "rms": round(rms(loop), 4),
                "gain": [[round(x, 2), round(level[x] * k, 6)] for x in xs],
                "rate": [[1.0, round(1.0 / root, 6)], [round(speed_max, 1), round(speed_max / root, 5)]],
            })
        manifest["transmission"] = entries
        manifest["transmissionMix"] = {
            "throttleGain": throttle_gain,
            "view": {v: round(at_view(v, tr["event"], 0.0), 6) for v in ("int", "ext")},
            "maxSpeed": speed_max,
        }

    def port_transmission_auto(tr: dict[str, Any]) -> None:
        """The transmission as its event mixes it (`transmission.auto`), for an event the speed-sheet port above does not
        read: recordings pitched by curves on the speed parameter rather than autopitch, on sheets of other parameters
        (gated on the revs or the throttle), each with its own throttle curve. Every looping recording becomes one loop
        with its gain over speed and playback rate over speed (its autopitch on speed, if any, and its pitch curves),
        its own gain over the throttle (`throttle`) and, where it is gated on or follows the engine's revs, its gain over
        them (`rpm`). Its level is read where it is loudest; the gains over speed, throttle and rpm are its curves there.
        Parameters other than these are held as the automatic engine port holds them, or at `fixed`"""
        speed = tr.get("speedParam", "drivetrain_speed")
        ev_guid = tables.event(tr["event"])
        pinfo: dict[str, dict[str, Any]] = {}
        for p in tables.params.values():
            pinfo.setdefault(p["name"], p)
        speed_max = float(pinfo[speed]["max"])
        rpm_name = "rpms" if "rpms" in pinfo else None
        rpm_max = float(pinfo[rpm_name]["max"]) if rpm_name else 0.0
        held = {n: float(AUTO_HELD.get(n, p["min"])) for n, p in pinfo.items()}
        held.update(tr.get("fixed", {}))
        # `maxLoopS` (whole_loop): its whole loops held to that length; the 496R's on-load whine is 172 s, every 10 s of
        # it within 0.1 dB and 1 dB per octave of the first, and alone over the bank's size budget whole
        max_loop_s = max_loop_s_of(tr, whole, "transmission")
        recs = [r for r in event_sheet_instruments(tables, ev_guid) if r["wav"] is not None and r["wav"] in tables.wav_index and r["loop"] != 0]
        if not recs:
            raise ValueError(f"{tr['event']}: no looping recording")
        limiter = float(cfg["limiterRpm"])
        idle = float(cfg.get("idleRpm") or 1000.0)
        entries: list[dict[str, Any]] = []
        keys: set[float] = set()
        for n, rec in enumerate(recs, start=1):
            gates = rec["gates"]
            s_lo = max([0.0] + [s for s, _e in gates.get(speed, [])])
            s_hi = min([speed_max] + [min(e, speed_max) for _s, e in gates.get(speed, [])])
            r_lo = max([0.0] + [s for s, _e in gates.get(rpm_name, [])]) if rpm_name else 0.0
            r_hi = min([float("inf")] + [e for _s, e in gates.get(rpm_name, [])]) if rpm_name else float("inf")
            # The revs it is read at: inside its rpm range, as near the middle of idle to the limiter as that allows
            x_ref = min(max(0.5 * (idle + limiter), r_lo), min(r_hi, rpm_max) - 1.0) if rpm_name else 0.0
            # `rpmGateToLimiter`: a gate on the revs that closes under the car's limiter is held open from its top on, the
            # recording at its level there. The 496R's bank gates its on-load whine to 0-8400 rpm against a 10,000 rpm
            # limiter, so it fell silent over the top 1600 rpm of every gear: a gear whine follows the road speed, and
            # nothing else on the revs curves it
            gate_top = r_hi if rpm_name and tr.get("rpmGateToLimiter") and r_hi < limiter else None

            def level(s: float, t: float, x: float | None = None, rec: dict[str, Any] = rec, x_ref: float = x_ref) -> float:
                values = {**held, speed: s, "throttle": t}
                if rpm_name:
                    values[rpm_name] = x_ref if x is None else x
                return _auto_level_db(tables, rec, values)

            ss = sorted({round(float(v), 3) for v in _curve_grid(s_lo, s_hi, _points_on(tables, rec, speed) or [(s_lo, 0, 0), (s_hi, 0, 0)])}
                        | {round(float(v), 3) for v in np.linspace(s_lo, s_hi, 36)})
            ts = np.array(sorted({round(float(t), 4) for t in np.linspace(0.0, 1.0, 41)}
                                 | {round(float(p[0]), 4) for p in _points_on(tables, rec, "throttle") if 0.0 <= p[0] <= 1.0}
                                 | {round(v, 4) for s, e in gates.get("throttle", []) for v in (s, s - 0.001, e, e - 0.001) if 0.0 <= v <= 1.0}))
            coarse = [(level(s, t), s, t) for s in ss[:: max(1, len(ss) // 12)] + [ss[-1]] for t in ts[::4]]
            peak, s_ref, t_ref = max(coarse)
            t_ref = float(ts[int(np.argmax([level(s_ref, t) for t in ts]))])
            g_db = np.array([level(s, t_ref) for s in ss])
            s_ref = float(ss[int(np.argmax(g_db))])
            t_db = np.array([level(s_ref, t) for t in ts])
            peak = float(max(g_db.max(), t_db.max()))
            if peak < AUTO_SILENT_DB:
                continue
            # Its gain over the revs where it is loudest (its rpm range and any curve on the revs): 1 at the revs read
            rpm_table: list[list[float]] | None = None
            if rpm_name and (gates.get(rpm_name) or _points_on(tables, rec, rpm_name)):
                xs = sorted({round(float(v), 1) for v in _curve_grid(0.0, rpm_max, _points_on(tables, rec, rpm_name) or [(0.0, 0, 0), (rpm_max, 0, 0)])}
                            | {round(float(v), 1) for v in np.linspace(0.0, min(rpm_max, 1.2 * limiter), 25)}
                            | {round(v, 1) for v in (r_lo - 0.5, r_lo, r_hi - 0.5, r_hi) if 0.0 <= v <= rpm_max})
                at = level(s_ref, t_ref, x_ref)
                rpm_table = _thin([(x, _db_to_gain(level(s_ref, t_ref, x if gate_top is None else min(x, gate_top - 1.0)) - at)) for x in xs])
            # Its playback rate over speed: autopitch on speed (speed / root), times its pitch curves
            autopitch = tables.param_name(rec["autopitchParam"]) == speed and rec["root"] > 0
            pitch_at = {**held, "throttle": t_ref, **({rpm_name: x_ref} if rpm_name else {})}
            rs = sorted(set(ss) | {round(float(v), 3) for v in _curve_grid(0.0, speed_max, [p for p in _points_on(tables, rec, speed)] or [(0.0, 0, 0), (speed_max, 0, 0)])})
            rate = [(s, (max(s, 1.0) / float(rec["root"]) if autopitch else 1.0) * 2.0 ** (_auto_pitch_st(tables, rec, {**pitch_at, speed: s}) / 12.0)) for s in rs]
            values_ref = {**held, speed: s_ref, "throttle": t_ref, **({rpm_name: x_ref} if rpm_name else {})}
            sname, raw = (bank.get_whole_loop if whole else bank.get)(int(tables.wav_index[rec["wav"]]))
            used_samples.add(f"trans:{sname}")
            loop = whole_loop(raw, max_loop_s) if whole else make_seamless_loop(raw, LOOP_S, XFADE_S, RATE)
            native = rms(raw)
            stages = chain_effects(tables, rec["chain"], values_ref) if track_fx else []
            # `liveEq`: its three-band EQs left to the player, which runs them after the pitch change as the runtime does
            # (a recording pitched over octaves moves through their bands: measured on the 496R's band-stop whines, the
            # runtime's level over speed within 0.5-1.4 dB of the EQ run after the pitch, up to 5 dB off it baked); the
            # rest (reverb, low-pass) baked. Parameters it holds fixed only: an EQ automated over speed is not followed
            live = [st for st in stages if st["kind"] == "eq3"] if tr.get("liveEq") else []
            if any(st.get("bands") for st in live):
                raise ValueError("liveEq: the player's three-band EQ has no parallel bands (eq3Parallel)")
            stages = [st for st in stages if st not in live]
            if stages:
                baked = apply_track_effects(loop, [(1.0, [(1.0, stages)])], 1.0)
                native *= rms(baked) / max(1e-9, rms(loop))
                loop = baked
            loop = scale_under_peak(loop, BANK_MIX_FILE_RMS) if whole else level_signal(loop, BANK_MIX_FILE_RMS)
            fn = f"transmission_{n}.ogg"
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
            k = native / max(1e-9, rms(loop))
            key = round(s_ref, 1)
            while key in keys:
                key += 0.5
            keys.add(key)
            entries.append({
                "file": fn, "fsbName": sname, "layer": "on", "drivetrainSpeed": key, "channels": ch, "rms": round(rms(loop), 4),
                "gain": [[round(s, 2), round(_db_to_gain(v) * k, 6)] for s, v in zip(ss, g_db)],
                "rate": [[round(s, 2), round(r, 5)] for s, r in _thin(rate, 1e-4)],
                "throttle": [[round(t, 4), round(g, 5)] for t, g in _thin([(float(t), _db_to_gain(v - peak)) for t, v in zip(ts, t_db)])],
                **({"rpm": [[round(x, 1), round(g, 5)] for x, g in rpm_table]} if rpm_table else {}),
                **({"eq": [{"db": [round(float(d), 3) for d in st["db"]], "hz": [round(float(h), 2) for h in st["hz"]], "slope": int(st["slope"])} for st in live]} if live else {}),
            })
            print(f"[port_ac_bank] {tr['event']}: {sname} loudest at {s_ref:.0f} km/h, throttle {t_ref:.2f}"
                  + (f", rpm {x_ref:.0f} (range {r_lo:.0f}-{r_hi:.0f})" if rpm_table else "")
                  + f": {'autopitch on speed, ' if autopitch else ''}rate {rate[0][1]:.3f}-{rate[-1][1]:.3f}", file=sys.stderr)
        manifest["transmission"] = entries
        manifest["transmissionMix"] = {
            "throttleGain": [[0.0, 1.0], [1.0, 1.0]],
            "view": {v: round(at_view(v, tr["event"], 0.0), 6) for v in ("int", "ext")},
            "maxSpeed": speed_max,
        }

    # Transmission: one recording on the speed sheet, pitched by it; the throttle's curve on its track
    tr = spec.get("transmission")
    tr_insts = [i for i in event_instruments(tables, tr["event"]) if i["wav"] is not None] if tr else []
    if tr and tr.get("auto"):
        port_transmission_auto(tr)
    elif tr and (len(tr_insts) > 1 or track_fx):
        port_transmission_recordings(tr, tr_insts)
    elif tr:
        speed = tr.get("speedParam", "drivetrain_speed")
        insts = tr_insts
        if len(insts) != 1 or not insts[0]["sheet"] or insts[0]["sheet"][0] != speed or tables.param_name(insts[0]["autopitchParam"]) != speed:
            raise ValueError(f"{tr['event']}: not one recording on the {speed!r} sheet, pitched by it")
        inst = insts[0]
        speed_max = next(p["max"] for p in tables.params.values() if p["name"] == speed)
        xs = _curve_grid(0.0, speed_max, _curve_points(tables, inst, speed) or [(0.0, 0, 0), (speed_max, 0, 0)])
        ts = _curve_grid(0.0, 1.0, _curve_points(tables, inst, "throttle") or [(0.0, 0, 0), (1.0, 0, 0)])
        full = {"throttle": 1.0}
        sname, raw = bank.get(wav_of(inst))
        used_samples.add(f"trans:{sname}")
        # Keyed a little above its root so that 20 to 320 km/h stay within the player's 0.25 to 4 playback rates
        root = float(inst["root"])
        key = float(tr.get("key", root))
        loop, ch = loop_file("transmission.ogg", pitch_resample(raw, key, root, (0.25, 4.0)))
        k = rms(raw) / max(1e-9, rms(loop))
        manifest["transmission"] = [{
            "file": "transmission.ogg", "fsbName": sname, "layer": "on", "drivetrainSpeed": round(key, 1), "channels": ch,
            "rms": round(rms(loop), 4),
            "gain": [[round(x, 1), round(lin(instrument_level_db(tables, inst, {speed: x, **full})) * k, 6)] for x in xs],
        }]
        x0 = 100.0
        manifest["transmissionMix"] = {
            "throttleGain": [[round(t, 4), round(lin(instrument_level_db(tables, inst, {speed: x0, "throttle": t}) - instrument_level_db(tables, inst, {speed: x0, **full})), 5)] for t in ts],
            "view": {v: round(at_view(v, tr["event"], 0.0), 6) for v in ("int", "ext")},
            "maxSpeed": speed_max,
        }

    # Gear changes: the `state` sheet's upper half is an up-shift, its lower half a down-shift
    gear = spec.get("gear")
    if gear:
        for view in (v for v in ("int", "ext") if v in gear):
            insts = event_instruments(tables, gear[view])
            for role, state in (("gear_up", 1.0), ("gear_down", 0.0)):
                # (the listener behind the car, as the engine's `fixed` cone and the backfires hold it: some banks fade
                # their gear changes over the cone angle)
                values = {"state": state, "Distance": float(spec.get("distanceM", 1.0)), "Event Cone Angle": 0.0}
                active = [i for i in sounding(insts, values) if i["wav"] is not None]
                # (A multi instrument: its recordings, one picked per change)
                multis = [i for i in sounding(insts, values) if i["wav"] is None and i["playlist"]]
                if not active and not multis:
                    # (nothing on that half of the sheet: the source plays no sound for that change in that view)
                    print(f"[port_ac_bank] {gear[view]}: nothing sounds at state {state}, no {role}_{view}")
                    manifest.setdefault("silentEvents", []).append(f"{role}_{view}")
                    continue
                if len(multis) > 1:
                    raise ValueError(f"{gear[view]}: {len(active)} recordings and {len(multis)} multi instruments at state {state}")
                if not multis and len(active) > 1:
                    # Recordings the change starts together (the Ferrari 488 GTE Evo's cockpit up-shift: two shift sounds
                    # and the paddle's click): one one-shot of their mix, each at its level against the view's engine
                    parts, names = [], []
                    for i in active:
                        sname, x = layer(wav_of(i), 2.0 ** (instrument_pitch_st(tables, i, values) / 12.0), fx_of(i, values),
                                         float(i["startOffsetPct"]))
                        parts.append(at_view(view, gear[view], instrument_level_db(tables, i, values)) * x)
                        names.append(sname)
                    manifest["oneshots"].append(layered_oneshot(f"{role}_{view}", parts, " + ".join(names), 1.0))
                    continue
                if multis and active:
                    # A multi instrument with recordings over it, started together (Yezhrod's Vanwall's cockpit gear
                    # change): one one-shot per pick of the multi, the recordings mixed into each, each layer at its
                    # level, pitch and through its tracks' effects
                    mu = multis[0]
                    over = [(*layer(wav_of(i), 2.0 ** (instrument_pitch_st(tables, i, values) / 12.0), fx_of(i, values),
                                    float(i["startOffsetPct"])), instrument_level_db(tables, i, values)) for i in active]
                    for n, g in enumerate(mu["playlist"], start=1):
                        sub = tables.insts[g]
                        pick = layer(int(tables.wav_index[sub["wav"]]),
                                     2.0 ** ((instrument_pitch_st(tables, mu, values) + sub["pitch"]) / 12.0), fx_of(mu, values))
                        pick_db = instrument_level_db(tables, mu, values) + tables.inst_volume_db(sub)
                        layers = [(*pick, pick_db)] + over
                        manifest["oneshots"].append(layered_oneshot(
                            f"{role}_{view}", [x * np.float32(_db_to_gain(db)) for _s, x, db in layers],
                            "+".join(sname for sname, _x, _db in layers), at_view(view, gear[view], 0.0), n))
                    continue
                if multis:
                    mu = multis[0]
                    db = instrument_level_db(tables, mu, values)
                    for n, g in enumerate(mu["playlist"], start=1):
                        sub = tables.insts[g]
                        rate = 2.0 ** ((instrument_pitch_st(tables, mu, values) + sub["pitch"]) / 12.0)
                        manifest["oneshots"].append(oneshot(f"{role}_{view}", int(tables.wav_index[sub["wav"]]),
                                                            at_view(view, gear[view], db + tables.inst_volume_db(sub)), rate, n,
                                                            stages=fx_of(mu, values)))
                    continue
                inst = active[0]
                db = instrument_level_db(tables, inst, values)
                rate = 2.0 ** (instrument_pitch_st(tables, inst, values) / 12.0)
                manifest["oneshots"].append(oneshot(f"{role}_{view}", wav_of(inst), at_view(view, gear[view], db), rate, stages=fx_of(inst, values)))

    # Limiter: the event's one recording as a one-shot per view (`limiter_int`, `limiter_ext`), at its level and pitch
    # with `decay` at 0 (on the limiter; the CAT04's falls silent 0.137 s after `decay` starts to run), from its start
    # offset. A bank whose limiter event plays nothing lists it as `silent` instead. `release`: the event's `decay`
    # curve over the clip, `decay` read as the seconds since the cut (as the traction control's release is), and its
    # tracks' attack, for a limiter event that loops a long recording and lets its curves shape it (the Oreca 07's: 6 s
    # of engine, in from -42 dB over 0.1 s and out by 0.137 s, a burst that peaks 13 dB down; the runtime's hits carry
    # 15.1 dB less energy than the curve alone, as the two give)
    lim = spec.get("limiter")
    if lim:
        for view in ("int", "ext"):
            values = {"decay": 0.0, "Distance": float(spec.get("distanceM", 1.0)), **lim.get("fixed", {})}
            active = [i for i in sounding(event_instruments(tables, lim[view]), values) if i["wav"] is not None]
            if len(active) != 1:
                raise ValueError(f"{lim[view]}: {len(active)} recordings sound at {values}")
            inst = active[0]
            db = instrument_level_db(tables, inst, values)
            rate = 2.0 ** (instrument_pitch_st(tables, inst, values) / 12.0)
            envelope, attack = None, None
            if lim.get("release"):
                ds = _curve_grid(0.0, 1.0, _curve_points(tables, inst, "decay"))
                # (seconds of the recording: the event's seconds at the clip's playback rate)
                envelope = [(d * rate, lin(instrument_level_db(tables, inst, {**values, "decay": d}) - db)) for d in ds]
                found = instrument_attack(tables, inst)
                attack = (found[0], found[1] * rate) if found else None
            manifest["oneshots"].append(oneshot(f"limiter_{view}", wav_of(inst), at_view(view, lim[view], db), rate,
                                                attack=attack, stages=fx_of(inst, values),
                                                start_pct=float(inst["startOffsetPct"]), envelope=envelope))

    # Backfires: one multi instrument per view, played on a lift (sounds.ini [BACKFIRE]); its level at a shut throttle,
    # the throttle's curve on it kept for while it plays
    bf = spec.get("backfire")
    if bf:
        bini = ini.get("backfire", {})
        section: dict[str, Any] = {
            "triggerGas": bini.get("triggerGas", 0.8), "maxGas": bini.get("maxGas", 0.4),
            "minRpm": bini.get("minRpm", 0), "maxRpm": bini.get("maxRpm", 1e9),
            "throttleGain": {}, "chance": {}, "pitchJitterSt": {},
        }
        for view in ("int", "ext"):
            if view not in bf:
                # A view whose backfire event plays nothing (the Porsche 911 RSR's cockpit one; list it under `silent`):
                # no one-shots, and the player never plays one there
                section["throttleGain"][view] = [[0.0, 0.0], [1.0, 0.0]]
                section["chance"][view] = 0.0
                section["pitchJitterSt"][view] = 0.0
                continue
            insts = [i for i in event_instruments(tables, bf[view]) if i["playlist"]]
            if len(insts) != 1:
                raise ValueError(f"{bf[view]}: not one multi instrument")
            mu = insts[0]

            values = {"throttle": 0.0, "Event Cone Angle": 0.0, "Distance": float(spec.get("distanceM", 1.0))}
            db0 = instrument_level_db(tables, mu, values)
            ts = _curve_grid(0.0, 1.0, _curve_points(tables, mu, "throttle") or [(0.0, 0, 0), (1.0, 0, 0)])
            section["throttleGain"][view] = [[round(t, 4), round(lin(instrument_level_db(tables, mu, {**values, "throttle": t}) - db0), 5)] for t in ts]
            section["chance"][view] = round(mu["probability"] / 100.0, 4)
            section["pitchJitterSt"][view] = round(instrument_pitch_jitter_st(tables, mu), 4)
            # sounds.ini VOLUME_IN / VOLUME_OUT: the event's volume inside and outside
            volume = float(bini.get("volumeIn" if view == "int" else "volumeOut", 1.0))
            for n, g in enumerate(mu["playlist"], start=1):
                sub = tables.insts[g]
                sub_db = db0 + tables.inst_volume_db(sub)
                rate = 2.0 ** ((mu["pitch"] + sub["pitch"]) / 12.0)
                manifest["oneshots"].append(oneshot(f"backfire_{view}", int(tables.wav_index[sub["wav"]]), at_view(view, bf[view], sub_db) * volume, rate, n,
                                                    instrument_attack(tables, mu), stages=fx_of(mu, values)))
        manifest["backfire"] = section

    # Skids: a recording per view on the event's timeline, at the sounds.ini mix volume. A looping multi instrument (the
    # CAT04's three recordings a view) plays its recordings one after another: one loop of them in turn, each at its own
    # volume. Read at the view's listener distance (`distanceM`, per view, 1 m unless given) where a curve on the
    # built-in `Distance` sets the level. The section's own `trackEffects`: each view's loop through its tracks' chains
    # at that distance (the CAT04's cockpit skid is cut 25 dB above 400 Hz there, a rumble; outside it is flat)
    sk = spec.get("skid")
    if sk:
        manifest["skid"] = {}
        for view in ("int", "ext"):
            insts = [i for i in event_instruments(tables, sk[view]) if i["wav"] is not None or i["playlist"]]
            distance = {"Distance": float((sk.get("distanceM") or {}).get(view, 1.0))}
            if len(insts) > 1 and all(i["wav"] is not None for i in insts):
                # Recordings the timeline loops together (Yezhrod's Vanwall's cockpit skid: two, at their own pitches
                # and levels): each through its tracks' chains, at its pitch and level, the shorter repeated over the
                # longer, one loop of the mix played at rate 1
                parts = []
                for i in insts:
                    _n, x = (bank.get_whole_loop if whole else bank.get)(wav_of(i))
                    rate = 2.0 ** (instrument_pitch_st(tables, i, {}) / 12.0)
                    if sk.get("trackEffects"):
                        stages = chain_effects(tables, i["chain"], distance)
                        x = apply_track_effects(x, [(1.0, [(1.0, stages)])], rate) if stages else x
                    parts.append(ensure_2d(pitch_resample(ensure_2d(x), rate, 1.0, (0.25, 4.0))) * np.float32(lin(instrument_level_db(tables, i, distance))))
                length = max(len(x) for x in parts)
                ch = max(x.shape[1] for x in parts)
                raw = sum(np.repeat(np.resize(x, (length, x.shape[1])) if len(x) < length else x, ch // x.shape[1], axis=1) for x in parts).astype(np.float32)
                sname = " + ".join(bank.get(wav_of(i))[0] for i in insts)
                used_samples.add(f"skid:{sname}")
                fn = f"skid_{view}.ogg"
                loop, ch = loop_file(fn, raw)
                manifest["skid"][view] = {
                    "file": fn, "fsbName": sname, "channels": ch, "rms": round(rms(loop), 4),
                    "gain": round(at_view(view, sk[view], 0.0) * float(ini.get("skidMixVolume", 1.0)) * rms(raw) / rms(loop), 6),
                    "rate": 1.0,
                }
                continue
            if len(insts) != 1:
                raise ValueError(f"{sk[view]}: not one recording")
            inst = insts[0]
            db = instrument_level_db(tables, inst, {"Distance": float((sk.get("distanceM") or {}).get(view, 1.0))})
            if inst["playlist"]:
                subs = [tables.insts[g] for g in inst["playlist"]]
                if any(abs(sub["pitch"]) > 1e-6 for sub in subs):
                    raise ValueError(f"{sk[view]}: a multi instrument's entries at their own pitches")
                got = [(bank.get_whole_loop if whole else bank.get)(int(tables.wav_index[sub["wav"]])) for sub in subs]
                parts = [ensure_2d(x) * lin(tables.inst_volume_db(sub)) for sub, (_, x) in zip(subs, got)]
                ch = max(x.shape[1] for x in parts)
                raw = np.concatenate([np.repeat(x, ch, axis=1) if x.shape[1] < ch else x for x in parts]).astype(np.float32)
                sname = " + ".join(n for n, _ in got)
            else:
                sname, raw = (bank.get_whole_loop if whole else bank.get)(wav_of(inst))
            if sk.get("trackEffects"):
                stages = chain_effects(tables, inst["chain"], {"Distance": float((sk.get("distanceM") or {}).get(view, 1.0))})
                rate = 2.0 ** (instrument_pitch_st(tables, inst, {}) / 12.0)
                raw = apply_track_effects(raw, [(1.0, [(1.0, stages)])], rate) if stages else raw
            used_samples.add(f"skid:{sname}")
            fn = f"skid_{view}.ogg"
            loop, ch = loop_file(fn, raw, whole)
            manifest["skid"][view] = {
                "file": fn, "fsbName": sname, "channels": ch, "rms": round(rms(loop), 4),
                "gain": round(at_view(view, sk[view], db) * float(ini.get("skidMixVolume", 1.0)) * rms(raw) / rms(loop), 6),
                "rate": round(2.0 ** (instrument_pitch_st(tables, inst, {}) / 12.0), 5),
            }

    # Traction control: its recording looped while the cut is on, per view at its level and pitch; its `decay` curve
    # (the time since the cut, s) is the release. The section's own `trackEffects`: a loop per view (`views`), the
    # recording through that view's tracks' chains at the instrument's pitch. The Ligier JS P4's cut plays through
    # three-band EQs that lift its lows (+7 dB in the cockpit, +16 dB outside) over its mids and highs: one file for both
    # views without them, fitted to the runtime's level, played its 1 to 16 kHz octaves 7 to 9 dB over the runtime's.
    # A view the section sets to null has no event in the bank (the Oreca 07's has no tractioncontrol_int): silent
    # there, at the other view's pitch, so the camera's crossfade bends nothing
    tc = spec.get("tractionControl")
    if tc:
        tc_fx = bool(tc.get("trackEffects"))
        entry: dict[str, Any] = {"gain": {}, "rate": {}}
        for view in ("int", "ext"):
            if not tc.get(view):
                continue
            insts = [i for i in event_instruments(tables, tc[view]) if i["wav"] is not None or i["playlist"]]
            if len(insts) != 1:
                raise ValueError(f"{tc[view]}: not one recording")
            inst = insts[0]
            db = instrument_level_db(tables, inst, {"decay": 0.0})
            # (a multi instrument, which picks one of its recordings per cut: its first, at its own level within it)
            rec = inst if inst["wav"] is not None else tables.insts[inst["playlist"][0]]
            if rec is not inst:
                db += tables.inst_volume_db(rec)
            sname, raw = (bank.get_whole_loop if whole else bank.get)(wav_of(rec))
            rate = 2.0 ** (instrument_pitch_st(tables, inst, {"decay": 0.0}) / 12.0)
            if tc_fx:
                stages = chain_effects(tables, inst["chain"], {"decay": 0.0})
                baked = apply_track_effects(raw, [(1.0, [(1.0, stages)])], rate) if stages else raw
                fn = f"tc_{view}.ogg"
                used_samples.add(f"tc:{sname}")
                loop, ch = loop_file(fn, baked, whole)
                one = {"file": fn, "fsbName": sname, "channels": ch, "rms": round(rms(loop), 4)}
                native = rms(baked) / rms(loop)
                if view == "ext":
                    # (the outside's loop as the entry's own `file`: a player that reads no `views` plays it in both)
                    entry.update(file=fn, fsbName=sname, channels=ch, rms=one["rms"])
                entry.setdefault("views", {})[view] = one
            elif "file" not in entry:
                used_samples.add(f"tc:{sname}")
                loop, ch = loop_file("tc.ogg", raw, whole)
                entry.update(file="tc.ogg", fsbName=sname, channels=ch, rms=round(rms(loop), 4))
                native = rms(raw) / rms(loop)
            if "release" not in entry:
                ds = _curve_grid(0.0, 1.0, _curve_points(tables, inst, "decay"))
                entry["release"] = [[round(d, 4), round(lin(instrument_level_db(tables, inst, {"decay": d}) - db), 5)] for d in ds if d <= 0.5]
            entry["gain"][view] = round(at_view(view, tc[view], db) * native, 6)
            entry["rate"][view] = round(rate, 5)
        for view, other in (("int", "ext"), ("ext", "int")):
            if view not in entry["gain"]:
                entry["gain"][view] = 0.0
                entry["rate"][view] = entry["rate"][other]
        manifest["tractionControl"] = entry

    # Turbo: its looping recordings, each a loop with its gain and playback rate over the event's boost parameter (as
    # the player's boost axis; `turboMix.maxBoost` its top) and its throttle curve; its blow-off, a multi instrument on
    # the low end of the boost sheet, as `blowoff_<view>` one-shots at their level at a shut throttle, played as the
    # boost falls into that range (`turboMix.bovBelow`) with the throttle's curve on it (`turboMix.bovThrottle`)
    tb = spec.get("turbo")
    if tb:
        boost = tb.get("boostParam", "boost")
        bmax = float(next(p["max"] for p in tables.params.values() if p["name"] == boost))
        held = {"throttle": 1.0, "bov": 0.0, "bov_decay": 0.0, "Event Cone Angle": 0.0, "Distance": float(spec.get("distanceM", 1.0)),
                **tb.get("fixed", {})}
        insts = event_instruments(tables, tb["event"])
        loops = [i for i in insts if i["wav"] is not None and (i["loop"] != 0 or tb.get("timelineLoop"))]
        if not loops:
            raise ValueError(f"{tb['event']}: no looping recording")
        entries = []
        for n, inst in enumerate(loops, start=1):
            xs = sorted({round(float(x), 4) for x in np.linspace(0.0, bmax, 41)} | {round(p[0], 4) for p in _curve_points(tables, inst, boost) if 0.0 <= p[0] <= bmax})
            ts = sorted({round(float(t), 4) for t in np.linspace(0.0, 1.0, 21)} | {round(p[0], 4) for p in _curve_points(tables, inst, "throttle") if 0.0 <= p[0] <= 1.0})
            top = instrument_level_db(tables, inst, {**held, boost: bmax})
            sname, raw = (bank.get_whole_loop if whole else bank.get)(wav_of(inst))
            used_samples.add(f"turbo:{sname}")
            loop = ensure_2d(raw).copy() if whole else make_seamless_loop(raw, LOOP_S, XFADE_S, RATE)
            native = rms(raw)
            stages = fx_of(inst, {**held, boost: bmax})
            if stages:
                baked = apply_track_effects(loop, [(1.0, [(1.0, stages)])], 1.0)
                native *= rms(baked) / max(1e-9, rms(loop))
                loop = baked
            loop = scale_under_peak(loop, BANK_MIX_FILE_RMS) if whole else level_signal(loop, BANK_MIX_FILE_RMS)
            fn = f"turbo_{n}.ogg"
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
            k = native / max(1e-9, rms(loop))
            thr = _thin([(t, lin(instrument_level_db(tables, inst, {**held, boost: bmax, "throttle": t}) - top)) for t in ts])
            entries.append({
                "file": fn, "fsbName": sname, "layer": "on", "boost": round(bmax + 0.01 * (n - 1), 2), "channels": ch, "rms": round(rms(loop), 4),
                "gain": [[x, round(lin(instrument_level_db(tables, inst, {**held, boost: x})) * k, 6)] for x in xs],
                "rate": [[x, round(2.0 ** (instrument_pitch_st(tables, inst, {**held, boost: x}) / 12.0), 5)] for x in xs],
                **({"throttle": [[round(t, 4), round(g, 5)] for t, g in thr]} if any(abs(g - 1.0) > 1e-3 for _t, g in thr) else {}),
            })
        manifest["turbo"] = entries
        mix: dict[str, Any] = {"view": {v: round(at_view(v, tb["event"], 0.0), 6) for v in ("int", "ext")}, "maxBoost": bmax}
        bovs = [i for i in insts if i["playlist"] and i["sheet"] and i["sheet"][0] == boost]
        if len(bovs) > 1:
            raise ValueError(f"{tb['event']}: {len(bovs)} multi instruments on the {boost!r} sheet")
        if bovs:
            mu = bovs[0]
            # `bovDb`: the blow-off's own offset from the loop, measured against the runtime (the event's spatialDb and
            # outsideDb are fitted to its loop); one number, or one per view (the Ferrari 488 GTE Evo's blow-off is 2.2 dB
            # louder against its loop outside than in the cockpit)
            bov_spec = tb.get("bovDb", 0.0)
            bov_db = lambda view: float(bov_spec[view] if isinstance(bov_spec, dict) else bov_spec)
            # (at its range's start, or where it is loudest in the range when it fades in there: the Ferrari 488 GTE
            # Evo's comes in over the first 0.07 bar of its range and goes out over the last 0.13)
            start = max(0.0, mu["sheet"][1])
            at_boost = lambda b: instrument_level_db(tables, mu, {**held, boost: float(b), "throttle": 0.0})
            loudest = max(np.linspace(start, min(mu["sheet"][2], bmax), 41)[:-1], key=at_boost)
            values = {**held, boost: start if at_boost(start) >= at_boost(loudest) - 0.01 else float(loudest), "throttle": 0.0}
            db0 = instrument_level_db(tables, mu, values)
            ts = _curve_grid(0.0, 1.0, _curve_points(tables, mu, "throttle") or [(0.0, 0, 0), (1.0, 0, 0)])
            mix["bovBelow"] = round(min(mu["sheet"][2], bmax), 4)
            mix["bovThrottle"] = [[round(t, 4), round(lin(instrument_level_db(tables, mu, {**values, "throttle": t}) - db0), 5)] for t in ts]
            for view in ("int", "ext"):
                for n, g in enumerate(mu["playlist"], start=1):
                    sub = tables.insts[g]
                    rate = 2.0 ** ((instrument_pitch_st(tables, mu, values) + sub["pitch"]) / 12.0)
                    manifest["oneshots"].append(oneshot(f"blowoff_{view}", int(tables.wav_index[sub["wav"]]),
                                                        at_view(view, tb["event"], db0 + tables.inst_volume_db(sub) + bov_db(view)), rate, n,
                                                        stages=fx_of(mu, values)))
        bov_from = tb.get("bovFrom")
        if bov_from:
            if bovs:
                raise ValueError(f"{tb['event']}: a blow-off of its own and `bovFrom`")
            # The blow-off a one-shot on each engine event's `bov` sheet: at its level there, on the engine's scale
            # (the same event), the throttle's curve on it kept
            bov_db = float(tb.get("bovDb", 0.0))
            for view in ("int", "ext"):
                ev = bov_from[view]
                fixed = cfg.get("engineFromBank", {}).get(view, {}).get("fixed", {})
                shots = [i for i in event_instruments(tables, ev)
                         if i["wav"] is not None and i["loop"] == 0 and i["sheet"] and i["sheet"][0] == "bov"]
                if len(shots) != 1:
                    raise ValueError(f"{ev}: {len(shots)} one-shots on the 'bov' sheet")
                sh = shots[0]
                values = {**held, **fixed, "bov": max(0.0, sh["sheet"][1]), "throttle": 0.0}
                db0 = instrument_level_db(tables, sh, values)
                rate = 2.0 ** (instrument_pitch_st(tables, sh, values) / 12.0)
                ts = _curve_grid(0.0, 1.0, _curve_points(tables, sh, "throttle") or [(0.0, 0, 0), (1.0, 0, 0)])
                curve = [[round(t, 4), round(lin(instrument_level_db(tables, sh, {**values, "throttle": t}) - db0), 5)] for t in ts]
                # (The player takes one throttle curve for both views' blow-offs)
                if mix.get("bovThrottle", curve) != curve:
                    raise ValueError(f"{ev}: its blow-off's throttle curve differs from the other view's")
                mix["bovThrottle"] = curve
                manifest["oneshots"].append(oneshot(f"blowoff_{view}", wav_of(sh), at_view(view, ev, db0 + bov_db), rate,
                                                    stages=fx_of(sh, values)))
            mix["bovBelow"] = round(float(bov_from["below"]), 4)
        manifest["turboMix"] = mix

    # Wind, tyres rolling, bodywork: the recordings that sound at the held parameters, mixed into one loop (they share
    # their track's curves), with gain and rate tables over the driving parameter and, from sounds.ini, the volume AC's
    # SPEED_GAIN / VOLUME_GAIN give the event (min(VOLUME_GAIN, a v + b v^2), v in km/h)
    for key, tag in (("wind", "wind"), ("tyreRolling", "tyre_rolling"), ("bodywork", "bodywork")):
        es = spec.get(key)
        if not es:
            continue
        param = es["param"]
        held = {**es.get("fixed", {})}
        pmax = next(p["max"] for p in tables.params.values() if p["name"] == param)
        insts = [i for i in sounding(event_instruments(tables, es["event"]), {**held, param: pmax * 0.8}) if i["wav"] is not None]
        if not insts:
            raise ValueError(f"{es['event']}: nothing sounds at {held}")
        xs = _curve_grid(0.0, pmax, [p for i in insts for p in _curve_points(tables, i, param)] or [(0.0, 0, 0), (pmax, 0, 0)])
        ref = {**held, param: pmax * 0.8}
        parts = []
        for inst in insts:
            sname, raw = bank.get(wav_of(inst))
            used_samples.add(f"{tag}:{sname}")
            part = level_signal(make_seamless_loop(raw, LOOP_S, XFADE_S, RATE), rms(raw))
            parts.append(ensure_2d(part) * lin(instrument_level_db(tables, inst, ref)))
        width = max(p.shape[1] for p in parts)
        mix = sum(np.repeat(p, width // p.shape[1], axis=1) for p in parts)
        fn = f"{tag}.ogg"
        loop = level_signal(mix, BANK_MIX_FILE_RMS)
        ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
        k = rms(mix) / rms(loop) / lin(instrument_level_db(tables, insts[0], ref))
        vol = ini.get(key, {})

        def ini_volume(v: float, vol: dict[str, Any] = vol) -> float:
            if not vol:
                return 1.0
            return min(float(vol["volumeGain"]), float(vol.get("speedGain0", 0.0)) * v + float(vol.get("speedGain1", 0.0)) * v * v)

        manifest[key] = {
            "file": fn, "fsbName": "+".join(bank.get(wav_of(i))[0] for i in insts), "channels": ch, "rms": round(rms(loop), 4),
            "param": "bodywork" if key == "bodywork" else "speedKmh",
            # The first recording's curves stand for all: they share the track that carries them
            "gain": [[round(x, 3), round(lin(instrument_level_db(tables, insts[0], {**held, param: x})) * k * ini_volume(x), 6)] for x in xs],
            "rate": [[round(x, 3), round(2.0 ** (instrument_pitch_st(tables, insts[0], {**held, param: x}) / 12.0), 5)] for x in xs],
            "view": {v: round(at_view(v, es["event"], 0.0), 6) for v in ("int", "ext")},
        }

    # Events that must stay silent at the parameters the car gives them
    silent = []
    for name, values in spec.get("silent", {}).items():
        loud = [i for i in event_instruments(tables, name) if _on_sheet(i, values) and instrument_level_db(tables, i, values) > -60.0]
        if loud:
            raise ValueError(f"{name}: {len(loud)} instruments sound at {values}")
        silent.append(name)
    # A bank with no transmission event at all plays none either (iballobar13's Copa Montana): listed as its source's
    # silent transmission, as a bank whose transmission event plays nothing lists it under `silent`
    if "transmission" not in spec and "transmission" not in silent \
            and not any(path.rsplit("/", 1)[-1] == "transmission" and g in tables.events for g, path in tables.event_paths.items()):
        silent.append("transmission")
    # Events left out by choice, so that nothing plays for them at all (iballobar13's Copa Montana's wind, the
    # user's call on 9 Dec 2026)
    for name in spec.get("muted", []):
        if name != "wind":
            raise ValueError(f"muted: only the wind can be left out, not {name}")
        if name in spec:
            raise ValueError(f"{name}: both ported and muted")
        silent.append(name)
    # (after any view's gear change the source leaves silent, `gear_down_ext`)
    manifest["silentEvents"] = manifest.get("silentEvents", []) + silent


def port_car(
    car_id: str, cfg: dict[str, Any], ffmpeg: str | None, banks_root: Path = BANKS_ROOT, bank: LazyBank | None = None
) -> dict[str, Any]:
    """`bank`: the one bank, already open, both views are taken from (an automatic config's)"""
    out_dir = REPO_ROOT / cfg["outDir"]
    out_dir.mkdir(parents=True, exist_ok=True)

    int_bank_path = resolve_bank_path(cfg["intBank"], banks_root)
    ext_bank_path = resolve_bank_path(cfg.get("extBank", cfg["intBank"]), banks_root)

    raw_pcm16 = bool(cfg.get("rawPcm16", False))
    eq3_parallel = bool(cfg.get("eq3Parallel", False))
    if bank is not None:
        int_bank = ext_bank = bank
    else:
        int_bank = LazyBank(int_bank_path, ffmpeg, raw_pcm16, eq3_parallel)
        ext_bank = int_bank if ext_bank_path == int_bank_path else LazyBank(ext_bank_path, ffmpeg, raw_pcm16, eq3_parallel)

    manifest: dict[str, Any] = {
        "source": cfg["sourceDescription"],
        "sampleRate": RATE,
        "loopSeconds": LOOP_S,
        "engine": {"ext": [], "int": []},
        "turbo": [],
        "transmission": [],
        "oneshots": [],
        "throttleCurve": cfg.get("throttleCurve"),
        # The player's generic lift-off pops; a bank whose backfires come from its own events (`eventsFromBank`) has none
        **({"lift": cfg["lift"]} if "lift" in cfg else {}),
        "limiterRetriggerS": cfg.get("limiterRetriggerS", 0.85),
    }
    if "shift" in cfg:
        manifest["shift"] = cfg["shift"]

    used_samples: set[str] = set()
    max_boundary_jump = 0.0
    lo_hi = cfg.get("resampleRange", [0.58, 1.65])
    resample_range = (float(lo_hi[0]), float(lo_hi[1]))

    # 1. Engine loops (ext and int, on and off). `viewEq`: the EQ the bank's own mixer puts on a view (an outside sound
    # made from the cockpit recordings), run over each loop as heard at its anchor, before it is looped and levelled
    view_eq: dict[str, list[dict[str, Any]]] = cfg.get("viewEq", {})
    # `engineFromBank`: the engine events' own mix instead of hand-picked anchors (port_engine_from_bank)
    from_bank = port_engine_from_bank(cfg, out_dir, int_bank, ext_bank, ffmpeg, manifest, used_samples) if "engineFromBank" in cfg else None
    if from_bank:
        max_boundary_jump = from_bank["maxBoundaryJump"]
    # `eventsFromBank`: the transmission, gears, backfires, skids, traction control and ambient loops from the bank's own
    # events (port_events_from_bank); none of them is then derived or taken by sample name below
    events_port = "eventsFromBank" in cfg
    if events_port:
        if from_bank is None:
            raise SystemExit(f"{car_id}: eventsFromBank needs engineFromBank (its levels are on the engine's scale)")
        port_events_from_bank(cfg, out_dir, int_bank, ffmpeg, manifest, from_bank["scales"], used_samples)
    for view, bank in (("int", int_bank), ("ext", ext_bank)) if from_bank is None else ():
        for layer in ("on", "off"):
            items = cfg["engine"][view][layer]
            n_items = len(items)
            for idx_item, item in enumerate(items):
                anchor_rpm = int(item["rpm"])
                root_rpm = float(item.get("rootRpm", anchor_rpm))
                spec = item["sample"]
                sname, raw_x = bank.get(spec)
                used_samples.add(f"{view}:{sname}")

                resampled = pitch_resample(raw_x, anchor_rpm, root_rpm, resample_range)
                if view_eq.get(view):
                    resampled = apply_eq(resampled, view_eq[view])
                loop = make_seamless_loop(resampled, LOOP_S, XFADE_S, RATE)

                # Consistent RMS curve across RPM: rises smoothly from idle to limiter, unless the anchor sets its own
                # level (a bank whose overrun fades out with rpm, as the 496R's does)
                frac = idx_item / max(1, n_items - 1)
                if "rms" in item:
                    target_rms = float(item["rms"])
                elif layer == "on":
                    target_rms = 0.165 + 0.055 * frac
                else:
                    target_rms = 0.125 + 0.050 * frac
                loop = level_signal(loop, target_rms)

                jump = float(np.max(np.abs(loop[0] - loop[-1])))
                max_boundary_jump = max(max_boundary_jump, jump)

                fn = f"engine_{view}_{layer}_{anchor_rpm}.ogg"
                ch = encode_ogg(ffmpeg, loop, out_dir / fn, quality=4)
                manifest["engine"][view].append(
                    {
                        "file": fn,
                        "fsbName": sname,
                        "layer": layer,
                        "rpm": anchor_rpm,
                        "channels": ch,
                        "rms": round(rms(loop), 4),
                    }
                )

    # 2. Turbo loops (for turbocharged engines)
    for t_item in cfg.get("turbo", []):
        layer = t_item["layer"]
        boost = float(t_item["boost"])
        sname, raw_x = int_bank.get(t_item["sample"])
        used_samples.add(f"turbo:{sname}")
        loop = make_seamless_loop(raw_x, LOOP_S, XFADE_S, RATE)
        loop = level_signal(loop, float(t_item.get("rms", 0.085 if layer == "on" else 0.065)))
        b_tag = int(round(boost * 10))
        fn = f"turbo_{layer}_{b_tag}.ogg"
        ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
        manifest["turbo"].append(
            {
                "file": fn,
                "layer": layer,
                "boost": boost,
                "channels": ch,
                "rms": round(rms(loop), 4),
            }
        )

    # 3. Transmission loops
    trans_cfg = cfg.get("transmission", [])
    if events_port:
        pass
    elif trans_cfg:
        for tr_item in trans_cfg:
            layer = tr_item["layer"]
            speed = int(tr_item["drivetrainSpeed"])
            sname, raw_x = int_bank.get(tr_item["sample"])
            used_samples.add(f"trans:{sname}")
            if "pitchRatio" in tr_item:
                raw_x = pitch_resample(raw_x, float(tr_item["pitchRatio"]), 1.0)
            loop = make_seamless_loop(raw_x, LOOP_S, XFADE_S, RATE)
            # whine sits well under the engine, at the level of the original F1 2026 and GT3 banks
            loop = level_signal(loop, float(tr_item.get("rms", 0.042 if layer == "on" else 0.028)))
            fn = f"trans_{layer}_{speed}.ogg"
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
            manifest["transmission"].append(
                {
                    "file": fn,
                    "layer": layer,
                    "drivetrainSpeed": speed,
                    "channels": ch,
                    "rms": round(rms(loop), 4),
                }
            )
    elif cfg.get("deriveTransmission", True):
        # Derive straight-cut gearbox whine from mid-RPM interior recording (not for an automatic port by the bank's
        # events, `deriveTransmission` false: a bank whose transmission event plays nothing has no whine in AC)
        int_on = from_bank["specs"]["int"]["on"] if from_bank else [e["sample"] for e in cfg["engine"]["int"]["on"]]
        int_on = int_on or from_bank["specs"]["int"]["off"]
        mid_spec = int_on[len(int_on) // 2]
        sname, mid_x = int_bank.get(mid_spec)
        for layer, speed in (("on", 200), ("off", 200)):
            loop = derive_transmission_from_engine(mid_x, is_on=(layer == "on"))
            fn = f"trans_{layer}_{speed}.ogg"
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
            manifest["transmission"].append(
                {
                    "file": fn,
                    "layer": layer,
                    "drivetrainSpeed": speed,
                    "channels": ch,
                    "rms": round(rms(loop), 4),
                }
            )

    # 4. Skid loops (optional per view)
    if "skid" in cfg and cfg["skid"]:
        skid_obj: dict[str, Any] = {}
        for view, spec in cfg["skid"].items():
            sname, raw_x = int_bank.get(spec)
            used_samples.add(f"skid:{sname}")
            loop = make_seamless_loop(raw_x, LOOP_S, XFADE_S, RATE)
            loop = level_signal(loop, 0.16)
            fn = f"skid_{view}.ogg"
            ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
            skid_obj[view] = {
                "file": fn,
                "channels": ch,
                "rms": round(rms(loop), 4),
            }
        manifest["skid"] = skid_obj

    # 5. Traction control loop
    if "tractionControl" in cfg and cfg["tractionControl"]:
        sname, raw_x = int_bank.get(cfg["tractionControl"])
        used_samples.add(f"tc:{sname}")
        loop = make_seamless_loop(raw_x, LOOP_S, XFADE_S, RATE)
        loop = level_signal(loop, 0.16)
        fn = "tc.ogg"
        ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
        manifest["tractionControl"] = {
            "file": fn,
            "channels": ch,
            "rms": round(rms(loop), 4),
        }

    # 5b. Ambient raw loops (optional): wind, tyre rolling and bodywork, played by speed and suspension activity in
    # place of CarAudio's procedural layers
    for key, (tag, level) in {"wind": ("wind", 0.16), "tyreRolling": ("tyre_rolling", 0.16), "bodywork": ("bodywork", 0.16)}.items():
        spec = cfg.get("ambient", {}).get(key)
        if spec is None:
            continue
        sname, raw_x = int_bank.get(spec)
        used_samples.add(f"{tag}:{sname}")
        loop = make_seamless_loop(raw_x, LOOP_S, XFADE_S, RATE)
        loop = level_signal(loop, level)
        fn = f"{tag}.ogg"
        ch = encode_ogg(ffmpeg, loop, out_dir / fn, force_mono=True, quality=4)
        manifest[key] = {"file": fn, "channels": ch, "rms": round(rms(loop), 4)}

    # 6. Oneshots
    oneshot_cfg = cfg.get("oneshots", {})
    for role, specs in oneshot_cfg.items():
        for i, spec in enumerate(specs):
            try:
                sname, raw_x = int_bank.get(spec)
            except KeyError:
                sname, raw_x = ext_bank.get(spec)
            used_samples.add(f"oneshot:{sname}")
            clip = prepare_oneshot(raw_x)
            safe_tag = f"{role}_{i + 1}" if len(specs) > 1 else role
            fn = f"oneshot_{safe_tag}.ogg"
            ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
            manifest["oneshots"].append(
                {
                    "file": fn,
                    "fsbName": sname,
                    "role": role,
                    "channels": ch,
                    "seconds": round(len(clip) / RATE, 3),
                    "peak": round(float(np.abs(clip).max()), 3),
                }
            )

    existing_roles = {o["role"] for o in manifest["oneshots"]}
    # A bank ported from its events makes no one-shot of its own: its gear, backfire and limiter events are what they are
    if events_port:
        existing_roles |= {"gear_up", "gear_down", "shift_cut", "limiter", "backfire_int", "backfire_ext", "blowoff"}
        # (`deriveLimiter`: the limiter derived from the engine all the same)
        if cfg["eventsFromBank"].get("deriveLimiter") and "limiter" not in {o["role"] for o in manifest["oneshots"]}:
            existing_roles.discard("limiter")
    # The highest recordings (the bank's own, by root, with `engineFromBank`): sources of the derived one-shots
    specs = from_bank["specs"] if from_bank else {v: {lay: [e["sample"] for e in cfg["engine"][v][lay]] for lay in ("on", "off")} for v in ("int", "ext")}
    # (A layer an automatic port's engine event hasn't got: the other's)
    high_on_spec = (specs["int"]["on"] or specs["int"]["off"])[-1]
    _, high_on_x = int_bank.get(high_on_spec)
    high_off_spec = (specs["int"]["off"] or specs["int"]["on"])[-1]
    _, high_off_x = int_bank.get(high_off_spec)
    ext_off_spec = (specs["ext"]["off"] or specs["ext"]["on"])[-1]
    _, ext_off_x = ext_bank.get(ext_off_spec)

    shift_source_name = cfg.get("shiftFallbackSample")
    # AC's "missgear" is the missed-gear grind: never a shift sound
    if shift_source_name and "missgear" in shift_source_name.lower():
        raise SystemExit(f"{car_id}: shiftFallbackSample {shift_source_name!r} is the missed-gear grind; use a backfire")
    if shift_source_name:
        try:
            _, shift_base_x = int_bank.get(shift_source_name)
        except KeyError:
            _, shift_base_x = ext_bank.get(shift_source_name)
        used_samples.add(f"oneshot:{shift_source_name}")
    else:
        shift_base_x = high_off_x

    for s_role in ("gear_up", "gear_down", "shift_cut"):
        if s_role not in existing_roles:
            clip = derive_shift_from_bank(shift_base_x, high_off_x, s_role)
            fn = f"oneshot_{s_role}.ogg"
            ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
            manifest["oneshots"].append(
                {
                    "file": fn,
                    "fsbName": shift_source_name or str(high_off_spec),
                    "role": s_role,
                    "channels": ch,
                    "seconds": round(len(clip) / RATE, 3),
                    "peak": round(float(np.abs(clip).max()), 3),
                }
            )

    if "limiter" not in existing_roles:
        lim_spec = cfg.get("limiterFallbackSample", high_on_spec)
        lim_name, lim_x = int_bank.get(lim_spec)
        used_samples.add(f"oneshot:{lim_name}")
        # The source's FMOD autopitch root (the bank's own, for a recording its engine plays): pitch it to the car's
        # limiter like the engine loops around it
        lim_root = cfg.get("limiterRootRpm") or (from_bank["roots"].get(lim_name) if from_bank else None)
        if lim_root:
            lim_x = pitch_resample(lim_x, float(cfg["limiterRpm"]), float(lim_root), resample_range)
        clip = derive_limiter_from_high_rpm(lim_x)
        fn = "oneshot_limiter.ogg"
        ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
        manifest["oneshots"].append(
            {
                "file": fn,
                "fsbName": lim_name,
                "role": "limiter",
                "channels": ch,
                "seconds": round(len(clip) / RATE, 3),
                "peak": round(float(np.abs(clip).max()), 3),
            }
        )

    # (An automatic port by the bank's events makes none, `deriveBackfires` false: in AC a car backfires only by its own
    # backfire events)
    if "backfire_int" not in existing_roles and cfg.get("deriveBackfires", True):
        for i, clip in enumerate(derive_overrun_pops(high_off_x, count=3, is_ext=False)):
            fn = f"oneshot_backfire_int_{i + 1}.ogg"
            ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
            manifest["oneshots"].append(
                {
                    "file": fn,
                    "fsbName": str(high_off_spec),
                    "role": "backfire_int",
                    "channels": ch,
                    "seconds": round(len(clip) / RATE, 3),
                    "peak": round(float(np.abs(clip).max()), 3),
                }
            )

    if "backfire_ext" not in existing_roles and cfg.get("deriveBackfires", True):
        for i, clip in enumerate(derive_overrun_pops(ext_off_x, count=3, is_ext=True)):
            fn = f"oneshot_backfire_ext_{i + 1}.ogg"
            ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
            manifest["oneshots"].append(
                {
                    "file": fn,
                    "fsbName": str(ext_off_spec),
                    "role": "backfire_ext",
                    "channels": ch,
                    "seconds": round(len(clip) / RATE, 3),
                    "peak": round(float(np.abs(clip).max()), 3),
                }
            )

    if "blowoff" not in existing_roles and cfg.get("turbo"):
        t_spec = cfg["turbo"][0]["sample"]
        t_name, t_x = int_bank.get(t_spec)
        clip = derive_blowoff_from_turbo(t_x)
        fn = "oneshot_blowoff.ogg"
        ch = encode_ogg(ffmpeg, clip, out_dir / fn, force_mono=True, quality=4)
        manifest["oneshots"].append(
            {
                "file": fn,
                "fsbName": t_name,
                "role": "blowoff",
                "channels": ch,
                "seconds": round(len(clip) / RATE, 3),
                "peak": round(float(np.abs(clip).max()), 3),
            }
        )

    # Sections this bank lacks, taken from another LibreCorsa bank (`reuse`: its folder, the loops named in `sections`
    # copied with their manifest entries, and its one-shots of the `oneshotRoles` this port did not make), and manifest
    # sections passed through as they are (`manifestExtras`)
    reuse = cfg.get("reuse")
    if reuse:
        src_dir = REPO_ROOT / reuse["dir"]
        src_manifest = json.loads((src_dir / "manifest.json").read_text(encoding="utf-8"))
        for section in reuse.get("sections", []):
            entry = src_manifest.get(section)
            if entry is None:
                continue
            manifest[section] = entry
            if isinstance(entry, dict) and "file" in entry:
                shutil.copyfile(src_dir / entry["file"], out_dir / entry["file"])
        made = {o["role"] for o in manifest["oneshots"]}
        for o in src_manifest.get("oneshots", []):
            if o["role"] in reuse.get("oneshotRoles", []) and o["role"] not in made:
                shutil.copyfile(src_dir / o["file"], out_dir / o["file"])
                manifest["oneshots"].append(o)
    for key, value in cfg.get("manifestExtras", {}).items():
        manifest[key] = value
    # Sample names stay out of the published manifest when they name a team or a car (`hideSampleNames`)
    if cfg.get("hideSampleNames"):
        for view in ("ext", "int"):
            for e in manifest["engine"][view]:
                e.pop("fsbName", None)
        for group in ("turbo", "transmission", "oneshots"):
            for e in manifest[group]:
                e.pop("fsbName", None)

    # Remove any stale .ogg files in out_dir not referenced by this manifest
    referenced_files = {"manifest.json"}
    for view in ("ext", "int"):
        for e in manifest["engine"][view]:
            referenced_files.add(e["file"])
    for e in manifest.get("engineFront", []):
        referenced_files.add(e["file"])
    for e in manifest["turbo"]:
        referenced_files.add(e["file"])
    for e in manifest["transmission"]:
        referenced_files.add(e["file"])
    for e in manifest["oneshots"]:
        referenced_files.add(e["file"])
    for shots in manifest.get("rpmShots", {}).values():
        for e in shots:
            referenced_files.add(e["file"])
    if "skid" in manifest:
        for e in manifest["skid"].values():
            referenced_files.add(e["file"])
    if "tractionControl" in manifest:
        referenced_files.add(manifest["tractionControl"]["file"])
        for e in manifest["tractionControl"].get("views", {}).values():
            referenced_files.add(e["file"])
    for key in ("wind", "tyreRolling", "bodywork", "mgu"):
        if isinstance(manifest.get(key), dict) and "file" in manifest[key]:
            referenced_files.add(manifest[key]["file"])

    for existing in out_dir.glob("*.ogg"):
        if existing.name not in referenced_files:
            existing.unlink()

    manifest_path = out_dir / "manifest.json"
    text = json.dumps(manifest, indent=2)
    if "engineFromBank" in cfg:
        # A table's [x, y] points one to a line (its gain tables run to hundreds of them)
        text = re.sub(r"\[\s+(-?[\d.e+-]+),\s+(-?[\d.e+-]+)\s+\]", r"[\1, \2]", text)
    manifest_path.write_text(text + "\n", encoding="utf-8")

    total_bytes = sum(f.stat().st_size for f in out_dir.iterdir() if f.is_file())
    return {
        "car": car_id,
        "outDir": cfg["outDir"],
        "samplesUsed": len(used_samples),
        "filesWritten": len(referenced_files),
        "totalMB": round(total_bytes / (1024 * 1024), 3),
        "maxBoundaryJump": round(max_boundary_jump, 6),
        "intAnchors": sorted({e["rpm"] for e in manifest["engine"]["int"]}),
        "extAnchors": sorted({e["rpm"] for e in manifest["engine"]["ext"]}),
    }


# ---------------------------------------------------------------------------------------------------------------------
# An automatic config: a car whose bank has no entry in car_configs.json (scripts/mods/importers/ac-car.ts). AC banks
# name their samples by what they are: inside or outside the car ("int", "ext", "aft", "rear"), on or off the throttle,
# and the engine speed, as an rpm ("int_on_6000") or a word ("onlow", "offmedhigh", "idle"). The engine loops are those
# samples, their anchors spread over the car's own idle-to-limiter range; the one-shots, turbo, skid, traction-control
# and gearbox sounds are found by their names too, and what isn't there is derived as for the hand-made configs.
# ---------------------------------------------------------------------------------------------------------------------

# Engine speed words, as a share of the range from idle to the limiter
_LEVELS = (
    ("veryhigh", 0.95), ("vhigh", 0.95), ("medhigh", 0.65), ("midhigh", 0.65), ("highmed", 0.65), ("highmid", 0.65),
    ("lowmed", 0.38), ("medlow", 0.38), ("lowmid", 0.38), ("midlow", 0.38), ("verylow", 0.12), ("vlow", 0.12),
    ("medium", 0.5), ("med", 0.5), ("mid", 0.5), ("high", 0.8), ("low", 0.25), ("max", 1.0), ("redline", 1.0),
)
# Words that make a sample no engine loop, each a whole word of its name (a plural, or a number after it, too): "wind"
# is no part of "windsor", nor "trans" of "trans_am"
_NOT_ENGINE = (
    "shift", "gear", "gearbox", "backfire", "bov", "blowoff", "blow_off", "flutter", "turbo", "skid", "tyre", "tire",
    "wind", "door", "horn", "limit", "limiter", "brake", "body", "traction", "transmission", "whine", "crash", "scrape",
    "explosion", "unused", "gravel", "dirt", "bump", "kerb", "curb", "rolling", "pop", "crackle", "starter", "start",
    "pit", "click", "rain", "upshift", "downshift",
)
_NOT_ENGINE_RE = re.compile(r"(?<![a-z0-9])(?:" + "|".join(map(re.escape, _NOT_ENGINE)) + r")(?:e?s)?\d*(?![a-z0-9])")
# The throttle's layer, at the start of a word ("on", "offmedhigh", "power", "on6000"): what follows must be nothing, a
# number or a speed word, so "onboard" is no "on"
_LAYERS = (("off", "off"), ("on", "on"), ("coast", "off"), ("decel", "off"), ("power", "on"), ("accel", "on"), ("acc", "on"))


def _tokens(name: str) -> list[str]:
    return [t for t in re.split(r"[^a-z0-9]+", name.lower()) if t]


# Kunos's own banks, and the many mods made from them, name a loop by the engine speed it was recorded at and a take
# letter ("4118a", "7654a_ex_off", "6298a_off_inside"): on the throttle unless "off" is in the name. A bare number is
# such a loop only beside words that say where it was recorded ("6540_intake"), never beside others ("2017 WRC c3",
# a year). Other packs name the microphone and the speed: "9 EngA_03812" (the engine bay), "13 ExhL_05443" (the exhaust)
_RPM_TAKE = re.compile(r"(\d{3,5})([a-z]?)")
_THOUSANDS = re.compile(r"(\d{1,2})(half)?k(?:ish|rpm)?\d*")
_RPM_PLACES = {"front", "inside", "outside", "ex", "ext", "int", "intake", "mid", "long", "ok", "close", "far"}
_MIC = re.compile(r"(exh|eng)[a-z0-9]?")


_SPEED_THEN_LAYER = re.compile(r"([a-z]+?)(off|on)")


def _speed_series(name: str) -> tuple[tuple[str, ...], str, str | None] | None:
    """A name's words before its speed word, the speed word, and the layer joined to it ("…_shiro_highoff_ex": off;
    "…_shiro_high": None), or None for a name without one"""
    toks = _tokens(re.sub(r"\{[0-9a-fA-F-]{8,}\}", " ", name))
    for i, t in enumerate(toks):
        m = _SPEED_THEN_LAYER.fullmatch(t)
        if m and _level(m[1]) is not None:
            return tuple(toks[:i]), m[1], m[2]
        if _level(t) is not None:
            return tuple(toks[:i]), t, None
    return None


def _numbered_loop(toks: list[str], view: str | None, rear: bool) -> dict[str, Any] | None:
    """An on-throttle loop in Kunos's naming or a microphone pack's (above), or None"""
    mic = next((m for m in map(_MIC.fullmatch, toks) if m), None)
    for i, t in enumerate(toks):
        m, k = _RPM_TAKE.fullmatch(t), _THOUSANDS.fullmatch(t)
        rpm = int(m[1]) if m else int(k[1]) * 1000 + (500 if k[2] else 0) if k else 0
        if not 800 <= rpm <= 20000:
            continue
        others = toks[:i] + toks[i + 1:]
        if mic or (m and m[2]) or all(u in _RPM_PLACES or (u.isdigit() and int(u) < 100) for u in others):
            if mic and view is None:
                view = "ext" if mic[1] == "exh" else "int"
            return {"view": view, "layer": "on", "rpm": rpm, "rear": rear or bool(mic and mic[1] == "exh")}
    return None


def _level(word: str) -> float | None:
    """An engine speed word's share of the idle-to-limiter range ("low", "medhigh", "high2"), or None"""
    for key, share in _LEVELS:
        if word == key or word.startswith(key) and len(word) <= len(key) + 1:
            return share
    return None


def classify_engine_sample(name: str) -> dict[str, Any] | None:
    """What an engine loop's name says: {view: int / ext / None, layer: on / off / idle, share or rpm, rear: an
    exhaust-side recording}; None for a sample that isn't an engine loop"""
    # The GUID FMOD Studio puts after some names ("7k {9cdf2de4-829d-…}") is no part of the name: its hex groups would
    # read as engine speeds
    name = re.sub(r"\{[0-9a-fA-F-]{8,}\}", " ", name)
    low = name.lower()
    if _NOT_ENGINE_RE.search(low) or re.search(r"(^|[^a-z])bf\d*($|[^a-z])", low):
        return None
    toks = _tokens(name)
    view = None
    # "int" a word of its own, or with a number ("int2"): "integra" is a car's name; "in" beside the layer ("4c_in_on_low")
    if any(t in ("int", "in", "interior", "internal", "inside", "cockpit", "onboard", "incar") or re.fullmatch(r"int\d+", t) for t in toks):
        view = "int"
    elif any(t in ("ext", "ex", "exterior", "outside", "aft", "rear", "front", "exhaust") or t.endswith("ext") for t in toks):
        view = "ext"
    rear = any(t in ("aft", "rear", "exhaust", "back") for t in toks)
    layer, rest = None, []
    for t in toks:
        for prefix, lay in _LAYERS:
            after = t[len(prefix):]
            if t.startswith(prefix) and (not after or after.isdigit() or _level(after) is not None):
                layer = layer or lay
                rest.append(after)
                break
        else:
            # The speed word first ("highoff", "veryhighoff")
            m = _SPEED_THEN_LAYER.fullmatch(t)
            if m and _level(m[1]) is not None:
                layer = layer or m[2]
                rest.append(m[1])
            else:
                rest.append(t)
    # "idol": a spelling AC banks use; "ralenti", the French and Italian word
    if any(t.endswith(("idle", "idol")) or t == "ralenti" for t in toks):
        return {"view": view, "layer": "idle", "share": 0.0, "rear": rear}
    if layer is None:
        return _numbered_loop(toks, view, rear)
    for word in rest:
        share = _level(word)
        if share is not None:
            return {"view": view, "layer": layer, "share": share, "rear": rear}
    rpms = [int(t) for t in rest if t.isdigit() and 800 <= int(t) <= 20000]
    # Kunos's take letter after the speed ("5338a_off")
    rpms += [int(m[1]) for m in map(_RPM_TAKE.fullmatch, rest) if m and m[2]]
    # Thousands: "7.5k" or "2,5k" first (its "5k" is no speed of its own), then "7k", "9kish2", "11halfk"
    k = re.search(r"(?<![a-z0-9.])(\d{1,2})[.,](\d)k(?![a-z])", low)
    if k:
        rpms.insert(0, int(k[1]) * 1000 + int(k[2]) * 100)
    for t in rest:
        k = _THOUSANDS.fullmatch(t)
        if k:
            rpms.append(int(k[1]) * 1000 + (500 if k[2] else 0))
    rpms = [r for r in rpms if 800 <= r <= 20000]
    if rpms:
        return {"view": view, "layer": layer, "rpm": rpms[0], "rear": rear}
    return None


# An automatic config's engine loops: (view, layer) -> speed band (250 rpm) -> (the recording's rpm, sample, its score),
# and view -> the idle loop (sample, its score)
EngineLoops = tuple[dict[tuple[str, str], dict[int, tuple[int, str, tuple[Any, ...]]]], dict[str, tuple[str, tuple[Any, ...]]]]


def named_engine_loops(samples: list[dict[str, Any]], limiter_rpm: float, idle_rpm: float) -> EngineLoops:
    """The engine loops a bank's sample names say (`classify_engine_sample`), as auto_config takes them"""
    span = max(1000.0, limiter_rpm - idle_rpm)
    # view, layer -> speed band (250 rpm) -> (the recording's rpm, sample, its score)
    found: dict[tuple[str, str], dict[int, tuple[int, str, tuple[bool, bool, float]]]] = {}
    # view -> the idle loop (sample, its score)
    idles: dict[str, tuple[str, tuple[bool, bool, float]]] = {}
    # A bank that names its overrun loops by the speed word and "off" ("…_shiro_highoff_ex") names its
    # on-throttle ones by the speed word alone ("…_shiro_high"): those, where the words before the speed are the same
    # (so "f1_trans_high", a gearbox whine beside "f1_onhigh" loops, stays no engine loop)
    split = {s["index"]: _speed_series(s["name"]) for s in samples}
    off_series = {x[0] for x in split.values() if x and x[2] == "off"}
    # A number that names with a speed word carry too ("gt3r 992 dt on high" beside "gt3r 992 nurb on trn 4") is the
    # car's name, not the engine speed a loop was recorded at: at least three such names
    carried: dict[str, int] = {}
    for s in samples:
        c = classify_engine_sample(s["name"])
        if c is not None and "share" in c:
            for t in set(_tokens(re.sub(r"\{[0-9a-fA-F-]{8,}\}", " ", s["name"]))):
                if t.isdigit():
                    carried[t] = carried.get(t, 0) + 1
    not_rpm = {int(t) for t, n in carried.items() if n >= 3}
    for s in samples:
        if s["seconds"] < 0.6:
            continue
        c = classify_engine_sample(s["name"])
        x = split[s["index"]]
        if c is None and x and x[2] is None and x[0] in off_series:
            c = classify_engine_sample(re.sub(rf"(?<![a-z]){x[1]}(?![a-z])", "on" + x[1], s["name"].lower(), count=1))
        if c is None or c.get("rpm") in not_rpm:
            continue
        rpm = int(round(c["rpm"] if "rpm" in c else idle_rpm + c["share"] * span))
        spec = f"{s['name']}#{s['index']}"
        for view in ((c["view"],) if c["view"] else ("int", "ext")):
            if c["layer"] == "idle":
                score = (c["view"] == view, c["rear"] if view == "ext" else False, s["seconds"])
                if view not in idles or score > idles[view][1]:
                    idles[view] = (spec, score)
                continue
            for layer in (c["layer"],):
                slot = found.setdefault((view, layer), {})
                # One per 250 rpm: one named for this view, then an exhaust-side recording outside, then the longest
                score = (c["view"] == view, c["rear"] if view == "ext" else False, s["seconds"])
                band = int(round(rpm / 250))
                if band not in slot or score > slot[band][2]:
                    slot[band] = (rpm, spec, score)
    return found, idles


def auto_config(samples: list[dict[str, Any]], limiter_rpm: float, idle_rpm: float, boost: float = 0.0,
                source: str = "", loops: EngineLoops | None = None) -> dict[str, Any]:
    """A car_configs.json entry for a bank (`samples`: list_bank_samples' list) and the car's limiter and idle rpm: its
    engine loops those the names say (`named_engine_loops`), or `loops` (`event_engine_loops`: those its engine events
    play). Raises ValueError when there are none"""
    found, idles = loops if loops is not None else named_engine_loops(samples, limiter_rpm, idle_rpm)
    if not found:
        raise ValueError("the bank names no engine loops (no int/ext on/off samples)")
    span = max(1000.0, limiter_rpm - idle_rpm)
    other_view = {"int": "ext", "ext": "int"}

    def anchors(view: str, layer: str) -> list[dict[str, Any]]:
        # A layer the bank has no loops for borrows the other layer's (a bank without overrun recordings), then the
        # other view's
        slot = found.get((view, layer)) or found.get((view, "off" if layer == "on" else "on")) or \
            found.get((other_view[view], layer)) or next(iter(found.values()))
        # One recording for the layer where the other has several: the other's, as for a layer with none
        twin = found.get((view, "off" if layer == "on" else "on"))
        if len(slot) == 1 and twin and len(twin) >= 3:
            slot = twin
        # A view with few recordings of its own (a couple of exterior loops beside a full interior set) fills the speeds
        # it lacks from the other view's
        across = found.get((other_view[view], layer))
        if len(slot) < 3 and across and len(across) > len(slot):
            slot = {**across, **slot}
        rows = sorted(slot.values())
        out = [{"rpm": rpm, "rootRpm": rpm, "sample": spec} for rpm, spec, _score in rows]
        # The idle loop under them, where none of them is down there already
        idle = idles.get(view) or idles.get(other_view[view])
        if idle and out[0]["rpm"] > idle_rpm + 250:
            out.insert(0, {"rpm": int(idle_rpm), "rootRpm": int(idle_rpm), "sample": idle[0]})
        # The highest loop plays at the limiter, the lowest no higher than idle: the bank sweeps the car's own range,
        # each recording pitched from the speed it was made at (`rootRpm`)
        if len(out) == 1:
            out = [dict(out[0], rpm=int(idle_rpm)), dict(out[0], rpm=int(limiter_rpm))]
        out[-1]["rpm"] = max(out[-1]["rpm"], int(limiter_rpm))
        out[0]["rpm"] = min(out[0]["rpm"], int(idle_rpm))
        return out

    def named(pattern: str, exclude: str = r"^$") -> list[dict[str, Any]]:
        return [s for s in samples if re.search(pattern, s["name"], re.I) and not re.search(exclude, s["name"], re.I)]

    spec = lambda s: f"{s['name']}#{s['index']}"  # noqa: E731
    is_int = lambda s: any(t.startswith("int") for t in _tokens(s["name"]))  # noqa: E731
    cfg: dict[str, Any] = {
        "sourceDescription": source,
        "rawPcm16": True,
        "engine": {v: {lay: anchors(v, lay) for lay in ("on", "off")} for v in ("int", "ext")},
        "throttleCurve": {
            "ext": [[0.0, 0.0], [0.1, 0.25], [0.25, 0.55], [0.5, 0.8], [0.75, 0.94], [1.0, 1.0]],
            "int": [[0.0, 0.0], [0.1, 0.28], [0.25, 0.58], [0.5, 0.82], [0.75, 0.95], [1.0, 1.0]],
        },
        "lift": {"popMinRpm": int(idle_rpm + 0.7 * span), "crackleMinRpm": int(idle_rpm + 0.8 * span), "downshiftPopChance": 0.3},
    }
    oneshots: dict[str, list[str]] = {}
    shifts = named(r"shift|gear.?(up|dn|down)|(up|down)shift", r"miss")
    ups = [s for s in shifts if re.search(r"up", s["name"], re.I)] or shifts
    downs = [s for s in shifts if re.search(r"d(ow)?n", s["name"], re.I)] or shifts
    if ups:
        oneshots["gear_up"] = [spec(s) for s in ups[:4]]
    if downs:
        oneshots["gear_down"] = [spec(s) for s in downs[:4]]
    fires = [s for s in named(r"backfire|(^|[^a-z])bf\d*($|[^a-z])|_bf|crackle|pop", r"loop") if s["seconds"] < 3]
    if [s for s in fires if is_int(s)]:
        oneshots["backfire_int"] = [spec(s) for s in fires if is_int(s)][:6]
    if [s for s in fires if not is_int(s)]:
        oneshots["backfire_ext"] = [spec(s) for s in fires if not is_int(s)][:8]
        cfg["shiftFallbackSample"] = oneshots["backfire_ext"][0]
    bov = named(r"bov|blow.?off|flutter")
    if bov:
        oneshots["blowoff"] = [spec(bov[0])]
    if oneshots:
        cfg["oneshots"] = oneshots
    limiter = [s for s in named(r"limit") if s["seconds"] >= 0.5]
    if limiter:
        cfg["limiterFallbackSample"] = spec(max(limiter, key=lambda s: s["seconds"]))
    turbo = [s for s in named(r"turbo", r"bov|blow|flutter") if s["seconds"] >= 0.6]
    if turbo and boost > 0:
        t = spec(max(turbo, key=lambda s: s["seconds"]))
        cfg["turbo"] = [{"layer": "on", "boost": round(boost, 2), "sample": t}, {"layer": "off", "boost": round(boost, 2), "sample": t}]
    trans = [s for s in named(r"trans|whine|gearbox", r"traction") if s["seconds"] >= 0.6]
    if trans:
        t = spec(trans[0])
        cfg["transmission"] = [{"layer": "on", "drivetrainSpeed": 160, "sample": t, "rms": 0.03},
                               {"layer": "off", "drivetrainSpeed": 160, "sample": t, "rms": 0.022}]
    skid = [s for s in named(r"skid") if s["seconds"] >= 0.6]
    if skid:
        cfg["skid"] = {"int": spec(skid[0]), "ext": spec(skid[-1])}
    tc = [s for s in named(r"traction") if s["seconds"] >= 0.6]
    if tc:
        cfg["tractionControl"] = spec(tc[0])
    return cfg


def engine_events(tables: FmodEventTables) -> dict[str, bytes]:
    """The bank's engine events by view: engine_int and engine_ext by the GUIDs.txt beside it; where that names neither
    (no GUIDs.txt, or one copied from another car's bank), the events with the most recordings pitched by an rpm
    parameter, the one heard from a cone angle or distance outside"""
    out: dict[str, bytes] = {}
    for view in ("int", "ext"):
        try:
            out[view] = tables.event(f"engine_{view}")
        except ValueError:
            pass
    if out:
        return out
    pitched: list[tuple[int, bytes]] = []
    for g in tables.events:
        n = sum(1 for sh in tables.sheets if sh["event"] == g and re.search(r"rpm", tables.param_name(sh["param"]), re.I)
                for ig, _s, _l in sh["entries"] if ig in tables.insts and tables.insts[ig]["wav"] is not None
                and tables.insts[ig]["root"] > 0 and re.search(r"rpm", tables.param_name(tables.insts[ig]["autopitchParam"]), re.I))
        if n >= 2:
            pitched.append((n, g))
    for _n, g in sorted(pitched, key=lambda x: -x[0]):
        spatial = any(re.search(r"cone|distance", tables.param_name(p), re.I) for p in tables.events[g]["params"])
        out.setdefault("ext" if spatial else "int", g)
    return out


def event_engine_loops(bank_path: Path, samples: list[dict[str, Any]], limiter_rpm: float, idle_rpm: float) -> EngineLoops:
    """The engine loops a bank's own engine events play (`engine_events`), as auto_config takes them, for a bank whose
    sample names say nothing (FMOD Studio leaves the names out of most mods' banks: "0000", "0001" …) or name its loops
    in no way `classify_engine_sample` knows. Each recording an instrument plays on the event's rpm sheet, pitched by
    rpm (autopitch), is a loop recorded at its autopitch root; its layer is on or off by which end of the throttle its
    instrument, track and buses are louder at (a bank whose throttle opens no track of its own: on, and the overrun
    borrows it). Within each 250 rpm band, the loudest instrument's, then the one over the widest range. Recordings
    the config leaves out (`samples` without them) and near-silent instruments are passed over. An engine event that
    plays no recording itself but other events (event instruments) gives the loops of the events it nests"""
    tables = FmodEventTables(bank_path)
    names = {int(s["index"]): s["name"] for s in samples if s["seconds"] >= 0.6}
    found: dict[tuple[str, str], dict[int, tuple[int, str, tuple[Any, ...]]]] = {}
    idles: dict[str, tuple[str, tuple[Any, ...]]] = {}

    def throttle_db(obj: dict[str, Any], t: float) -> float:
        try:
            return tables.volume_db(obj, {"throttle": t}, vary="throttle")
        except (ValueError, KeyError):
            return 0.0

    def take(view: str, ev_guid: bytes) -> int:
        """The loops one event's rpm sheets play, into `found`; how many recordings it offered"""
        master = tables.events[ev_guid]["master"]
        n = 0
        for sh in tables.sheets:
            if sh["event"] != ev_guid or not re.search(r"rpm", tables.param_name(sh["param"]), re.I):
                continue
            for inst_guid, _start, length in sh["entries"]:
                inst = tables.insts.get(inst_guid)
                if inst is None or inst["wav"] is None or inst["wav"] not in tables.wav_index:
                    continue
                if not re.search(r"rpm", tables.param_name(inst["autopitchParam"]), re.I) or not 300 <= inst["root"] <= 25000:
                    continue
                idx = int(tables.wav_index[inst["wav"]])
                if idx not in names or tables.inst_volume_db(inst) < -30:
                    continue
                # The throttle's part in its level: the instrument's own automation, then each bus up to the master
                objs = [inst]
                g = inst["bus"]
                for _ in range(8):
                    if g not in tables.buses:
                        break
                    objs.append(tables.buses[g])
                    if g == master:
                        break
                    g = tables.buses[g]["out"]
                delta = sum(throttle_db(o, 1.0) - throttle_db(o, 0.0) for o in objs)
                layer = "on" if delta > -1.0 else "off"
                rpm = int(round(inst["root"]))
                spec = f"{names[idx]}#{idx}"
                score = (tables.inst_volume_db(inst), min(length, 20000.0))
                slot = found.setdefault((view, layer), {})
                band = int(round(rpm / 250))
                if band not in slot or score > slot[band][2]:
                    slot[band] = (rpm, spec, score)
                n += 1
        return n

    for view, ev_guid in engine_events(tables).items():
        if take(view, ev_guid):
            continue
        # An engine event whose sheets play other events (event instruments: nissan_skyline_r34_omori_factory_s1's
        # engine_int plays one nested event on and off the throttle): the loops of the events it nests
        inner = [tables.nested[ig] for sh in tables.sheets if sh["event"] == ev_guid for ig, _s, _l in sh["entries"] if ig in tables.nested]
        for g in dict.fromkeys(g for g in inner if g in tables.events and g != ev_guid):
            take(view, g)
    return found, idles


# ---------------------------------------------------------------------------------------------------------------------
# An automatic port by the bank's own events (`port_auto`'s first choice; names are the fallback for a bank whose events
# can't be read). Mods' sample names say little that can be trusted: a template's names left on other recordings, one
# recording played in both views or at another pitch than its name says (Rocket918's "3512a" plays at a root of 7024
# in engine_int), front, far and limiter microphones beside the rear ones. The events say it all: engine_int is the
# cockpit and engine_ext the outside, each instrument on the rpm sheet loops its recording pitched by rpm / root, and
# its tracks' volume curves on the throttle say when it sounds. `auto_engine_view` reads an engine event as
# bank_engine_view does for a hand-made config (`engineFromBank`), but takes what mods do instead of stopping at it:
# - an instrument on several sheets (the rpm sheet and a throttle range, a cone angle or distance range): it sounds while
#   every one of them holds; one in an event the engine event nests (an event instrument) too, its parameters the outer
#   event's of the same name
# - a one-shot (an instrument that plays once: a throttle stab, a shift clunk, a decel sweep) and a multi instrument
#   are no part of the steady engine and are left out; so is an instrument the held parameters silence
# - a pitch offset is folded into the loop's root; a pitch curve, an instrument with no autopitch on rpm (it loops at its
#   own pitch whatever the revs), and a root so far from where it plays that rpm / root leaves the player's 0.25..4 are
#   written as the loop's playback rate over rpm (`rate`)
# - every track has its own throttle curve: each loop carries its own (`throttle`, the instrument's level over the
#   throttle where it is loudest on rpm; an FMOD level is its curves' product, one per parameter), so the layers'
#   throttle gains are flat and a loop is in the layer whose end of the pedal it is louder at (the shift dips and the
#   opponents' far voices go by layer). One recording at one pitch on several tracks is one loop, at their summed power
#   (the nearest gain over rpm times gain over throttle), never two voices of one file
# - two recordings with one root in a layer are keyed half an rpm apart (the player keys loops by it)
# The outside is heard from behind the car (cone angle 0) at the chase camera's distance (`AUTO_HELD`)
# ---------------------------------------------------------------------------------------------------------------------

# The parameters the automatic port holds the engine events at: the listener straight behind the car (cone angle 0,
# where the rear microphones' tracks are full) at the chase camera's distance (m). Any other parameter (an
# extension's "Elevation", a "boost" on the engine) is held at its lowest value
AUTO_HELD = {"Event Cone Angle": 0.0, "Distance": 3.25}
# The throttle steps a chain's throttle-automated effect is followed at (`fxThrottle`), the loop's level through it
# interpolated between them
FX_THROTTLE_STEPS = tuple(round(float(t), 4) for t in np.linspace(0.0, 1.0, 21))
# An instrument whose loudest is below this (dB, as its event mixes it) is no part of the sound
AUTO_SILENT_DB = -50.0
# A layer's copy of an instrument below this share of its own level (amplitude) is left out
AUTO_MIN_SHARE = 0.03


def _bus_chain(tables: FmodEventTables, bus: bytes, master: bytes) -> list[dict[str, Any]] | None:
    """The buses from an instrument's track up to its event's master, or None when they don't lead there"""
    out, g = [], bus
    for _ in range(8):
        if g not in tables.buses:
            return None
        out.append(tables.buses[g])
        if g == master:
            return out
        g = tables.buses[g]["out"]
    return None


def multi_as_loop(tables: FmodEventTables, rec: dict[str, Any]) -> dict[str, Any] | None:
    """A multi instrument whose playlist is looping recordings, as its first would play on its own on the multi's sheet
    (`engineFromBank.wrappedLoops`): the multi's ranges, curves, autopitch, fades and tracks, the entry's volume and
    pitch added to the multi's (as on a backfire multi's recordings). The runtime picks one entry each time the multi
    starts and loops it: the Ferrari 488 GTE Evo's engine multis hold one recording each, the Nissan GT-R NISMO GT1's
    four takes of one overrun within 0.8 dB of each other, so the first stands for them. None for any other instrument"""
    playlist = rec.get("playlist") or []
    if rec["wav"] is not None or not playlist:
        return None
    subs = [tables.insts.get(g) for g in playlist]
    if any(not sub or sub.get("wav") is None or sub["wav"] not in tables.wav_index or sub.get("loop", 0) == 0 for sub in subs):
        return None
    sub = subs[0]
    return {**rec, "wav": sub["wav"], "loop": sub["loop"], "playlist": [],
            "volumeDb": float(rec["volumeDb"]) + float(sub["volumeDb"]), "pitch": float(rec["pitch"]) + float(sub["pitch"])}


def playlist_as_loop(tables: FmodEventTables, rec: dict[str, Any]) -> dict[str, Any] | None:
    """A looping multi instrument whose playlist is one-shot takes, as its first take looped on the multi's sheet
    (`engineFromBank.loopedPlaylists`): the runtime plays the takes one after another for as long as the multi plays, so
    the first take stands for them, looped, on the multi's ranges, curves, autopitch, fades and tracks, the take's
    volume and pitch added to the multi's. The McLaren MP4-13's outside engine has one, three 25 s takes of its
    high-rpm pull on 10 400-15 800 rpm whose levels sit within 0.1 dB of each other. None for any other instrument"""
    playlist = rec.get("playlist") or []
    if rec["wav"] is not None or not playlist or rec.get("loop", 0) == 0:
        return None
    subs = [tables.insts.get(g) for g in playlist]
    if any(not sub or sub.get("wav") is None or sub["wav"] not in tables.wav_index or sub.get("loop", 0) != 0 for sub in subs):
        return None
    sub = subs[0]
    return {**rec, "wav": sub["wav"], "loop": -1, "playlist": [],
            "volumeDb": float(rec["volumeDb"]) + float(sub["volumeDb"]), "pitch": float(rec["pitch"]) + float(sub["pitch"])}


def event_sheet_instruments(tables: FmodEventTables, ev_guid: bytes, gates: dict[str, list[tuple[float, float]]] | None = None,
                            depth: int = 0) -> list[dict[str, Any]]:
    """Every instrument an event plays from its parameter sheets, and those of the events it nests (event instruments,
    their parameters taken as the outer event's of the same name), each with the buses from its track up to its own
    event's master (`chain`) and the parameter ranges it plays in (`gates`: parameter name -> its ranges, all of which
    must hold; an end at the parameter's top is open)"""
    master = tables.events[ev_guid]["master"]
    gates = gates or {}
    found: dict[bytes, dict[str, Any]] = {}
    nested: dict[bytes, dict[str, list[tuple[float, float]]]] = {}
    for sh in tables.sheets:
        if sh["event"] != ev_guid:
            continue
        p = tables.params.get(sh["param"])
        pname = tables.param_name(sh["param"])
        top = p["max"] if p else float("inf")
        for ig, start, length in sh["entries"]:
            end = start + length
            rng = (float(start), float("inf") if end >= top - 0.01 else float(end))
            if ig in tables.nested:
                nested.setdefault(ig, {}).setdefault(pname, []).append(rng)
                continue
            inst = tables.insts.get(ig)
            if inst is None:
                continue
            rec = found.get(ig)
            if rec is None:
                chain = _bus_chain(tables, inst["bus"], master)
                if chain is None:
                    continue
                rec = found[ig] = {**inst, "guid": ig, "chain": chain, "gates": {k: list(v) for k, v in gates.items()}}
            rec["gates"].setdefault(pname, []).append(rng)
    out = list(found.values())
    for ig, own in nested.items():
        inner = tables.nested[ig]
        if inner not in tables.events or inner == ev_guid or depth >= 3:
            continue
        merged = {k: list(v) for k, v in gates.items()}
        for k, v in own.items():
            merged.setdefault(k, []).extend(v)
        out += event_sheet_instruments(tables, inner, merged, depth + 1)
    return out


def _gated(rec: dict[str, Any], values: dict[str, float]) -> bool:
    return all(start <= values.get(name, start) < end for name, rngs in rec["gates"].items() for start, end in rngs)


def _auto_level_db(tables: FmodEventTables, rec: dict[str, Any], values: dict[str, float], buses: bool = True) -> float:
    """An instrument's level as its event mixes it at these parameter values (dB, -80 for silence): its own volume
    (counted twice) and curves, each bus's curves (or volume) up to the master (not with `buses` False: its level into
    its track), its fades, and its sheets' ranges"""
    if not _gated(rec, values):
        return -80.0
    db = tables.inst_volume_db(rec) + (_auto_db(tables, rec, values) or 0.0)
    for bus in rec["chain"] if buses else []:
        auto = _auto_db(tables, bus, values)
        db += auto if auto is not None else bus["volumeDb"]
    for pr in rec["props"]:
        if pr["prop"] != 4:
            continue
        for c in pr["ctrls"]:
            ct = tables.ctrls[c]
            if ct["param"] not in tables.params:
                continue
            g = fmod_map(tables.maps[pr["map"]], fmod_curve(tables.curves[ct["curve"]], values[tables.param_name(ct["param"])]))
            db += 20.0 * float(np.log10(g)) if g > 1e-6 else -80.0
    return max(-80.0, db)


def view_pitch_st(view_spec: dict[str, Any]) -> float:
    """An engine view's `pitch` (a multiplier the game sets on the event instance: a mod's ext_config.ini
    [AUDIO_PITCH] ENGINE_INT / ENGINE_EXT, which the extension applies) in semitones; 0 when it has none"""
    return 12.0 * math.log2(float(view_spec.get("pitch", 1.0)))


def _auto_pitch_st(tables: FmodEventTables, rec: dict[str, Any], values: dict[str, float], bus_pitch: bool = False,
                   extra_st: float = 0.0) -> float:
    """An instrument's pitch offset (semitones): its own and the pitch curves (prop 1) on it and its buses; `bus_pitch`
    (`engineFromBank.busPitch`): with its buses' own pitches (an event's master transposing the event), where no curve
    on that bus replaces it. `extra_st`: the pitch the game sets on the whole event instance (a view's `pitch`)"""
    st = rec["pitch"] + extra_st
    if bus_pitch:
        st += sum(bus.get("pitchSt", 0.0) for bus in rec["chain"] if not any(pr["prop"] == 1 and pr["ctrls"] for pr in bus["props"]))
    for obj in [rec] + rec["chain"]:
        for pr in obj["props"]:
            if pr["prop"] != 1:
                continue
            for c in pr["ctrls"]:
                ct = tables.ctrls[c]
                if ct["param"] in tables.params:
                    st += fmod_map(tables.maps[pr["map"]], fmod_curve_at(tables.curves[ct["curve"]], tables.curve_kinds[ct["curve"]], values[tables.param_name(ct["param"])]))
    return st


def _points_on(tables: FmodEventTables, rec: dict[str, Any], param: str) -> list[tuple[float, float, float]]:
    """Every point of the curves on `param` (volume, pitch, fades) on an instrument and its buses"""
    return [
        p
        for obj in [rec] + rec["chain"]
        for pr in obj["props"]
        for c in pr["ctrls"]
        if tables.ctrls[c]["param"] in tables.params and tables.param_name(tables.ctrls[c]["param"]) == param
        for p in tables.curves[tables.ctrls[c]["curve"]]
    ]


def _track_rpm_gain(rec: dict[str, Any], track_rpm_db: dict[str, list[list[float]]] | None,
                    guid_of: dict[int, str]) -> Callable[[float], float]:
    """`trackRpmDb`'s dB at an rpm for an instrument: the sum of the tables of the buses on its chain whose guid (hex)
    starts with a key, each interpolated over rpm and held at its ends; 0 without any"""
    tabs = [t for key, t in (track_rpm_db or {}).items() for b in rec["chain"] if guid_of.get(id(b), "").startswith(key)]
    if not tabs:
        return lambda _x: 0.0
    return lambda x: float(sum(np.interp(x, [p[0] for p in t], [p[1] for p in t]) for t in tabs))


def auto_engine_view(tables: FmodEventTables, ev_guid: bytes, held: dict[str, float] | None = None,
                     effects: bool = False, bus_pitch: bool = False, track_db: dict[str, float] | None = None,
                     track_rpm_db: dict[str, list[list[float]]] | None = None,
                     pitch_st: float = 0.0, in_step: bool = False, multi_loops: bool = False,
                     wrapped_loops: bool = False, looped_playlists: bool = False,
                     distortion: bool = False, curves_add: bool = False) -> dict[str, Any]:
    """One view's engine as its event mixes it (see the section above), in bank_engine_view's shape: per layer its
    throttle gain and its recordings (sample, root, gain over rpm, start offset; `rate` for one that does not follow the
    revs), with `notes` on what was left out or approximated. Raises ValueError when nothing on the event loops with rpm.
    `effects` (`trackEffects`): each recording also carries `fx`, the effect chains of the tracks it plays on (each with
    its instances' energy, for a recording on several tracks), held where the other parameters are held, and where the
    throttle automates an effect on them, `fxThrottle`: the chains at each of FX_THROTTLE_STEPS. An instrument's silence
    is judged with its chain's gain. `bus_pitch`: the buses' own pitches count (_auto_pitch_st). `track_db`: dB added to every instrument routed
    through a bus whose guid (hex, as the tables print it) starts with the key: what a track's own panner does to its
    level, which this port does not read, measured against the runtime. `track_rpm_db` (`trackRpmDb`): dB over rpm
    (`[[rpm, dB], ...]`, held at its ends) added the same way: what a plugin on a bus does to its level with the revs,
    which this port does not run, measured against the runtime. `pitch_st`: the event instance's own pitch
    (semitones, a view's `pitch`), which transposes every recording on it. `in_step` (`voicesInStep`): each voice carries
    its `startKey`, so merge_one_pitch_voices adds the copies of a recording that start together as amplitudes.
    `multi_loops` (`multiLoops`): a non-looping multi instrument pitched by the revs plays as a loop of its first entry
    (its volume and pitch added to the multi's), as a bank that lays long recordings on the rpm sheet as one-shots
    sounds while the revs stay in their range: the Porsche 911 RSR's outside engine from 2700 to 8000 rpm (37-155 s
    recordings) and its cockpit's from 6000 to 8300. The runtime starts the entry from its top each time the revs enter
    and picks one of a multi's entries each time; the loop plays on through the range.
    `wrapped_loops` (`wrappedLoops`): a multi instrument whose playlist is looping recordings is its first recording's
    loop (multi_as_loop); other multis are left out.
    `looped_playlists` (`loopedPlaylists`): a looping multi instrument whose playlist is one-shot takes is its first take's
    loop (playlist_as_loop)
    `distortion` (`distortion`): its tracks' distortion is followed (chain_effects), its chains held at the revs the
    instrument is typically heard at and its loudest throttle (its throttle steps at those revs), each distortion with
    `inDb`, the instrument's level into its track there: its own volume and curves without its buses'. `curves_add`
    (`effectCurvesAdd`): an effect parameter's curves add (chain_effects)"""
    guid_of = {id(b): g.hex() for g, b in tables.buses.items()}

    def track_gain_db(rec: dict[str, Any]) -> float:
        return sum(db for key, db in (track_db or {}).items() for b in rec["chain"] if guid_of.get(id(b), "").startswith(key))

    def rpm_gain(rec: dict[str, Any]) -> Callable[[float], float]:
        return _track_rpm_gain(rec, track_rpm_db, guid_of)

    pinfo: dict[str, dict[str, Any]] = {}
    for p in tables.params.values():
        pinfo.setdefault(p["name"], p)
    rpm = next((n for n in pinfo if re.fullmatch(r"rpms?", n, re.I)), None) or next((n for n in pinfo if re.search(r"rpm", n, re.I)), "rpms")
    values0 = {n: float(AUTO_HELD.get(n, p["min"])) for n, p in pinfo.items()}
    values0.update(held or {})
    rpm_lo = float(pinfo[rpm]["min"]) if rpm in pinfo else 0.0
    rpm_hi = float(pinfo[rpm]["max"]) if rpm in pinfo else 20000.0
    notes: dict[str, list[str]] = {"oneShot": [], "multi": [], "silent": [], "fixedRate": [], "pitchCurve": [], "throttleFit": []}
    recs = event_sheet_instruments(tables, ev_guid)
    if wrapped_loops:
        recs = [multi_as_loop(tables, r) or r for r in recs]
    if looped_playlists:
        recs = [playlist_as_loop(tables, r) or r for r in recs]
    # The throttle axis: every curve point and range edge on it, and steps between
    t_marks = {round(float(t), 4) for t in np.linspace(0.0, 1.0, 41)}
    for rec in recs:
        t_marks.update(round(float(p[0]), 4) for p in _points_on(tables, rec, "throttle") if 0.0 <= p[0] <= 1.0)
        for s, e in rec["gates"].get("throttle", []):
            t_marks.update(round(v, 4) for v in (s, s - 0.001, e, e - 0.001) if 0.0 <= v <= 1.0)
    ts = np.array(sorted(t_marks))
    items: list[dict[str, Any]] = []
    for rec in recs:
        if multi_loops and rec["wav"] is None and rec["loop"] == 0 and rec["playlist"] and rec["root"] > 0 \
                and re.search(r"rpm", tables.param_name(rec["autopitchParam"]), re.I):
            sub = tables.insts[rec["playlist"][0]]
            rec = {**rec, "wav": sub["wav"], "loop": -1, "volumeDb": rec["volumeDb"] + sub["volumeDb"],
                   "pitch": rec["pitch"] + sub["pitch"]}
            notes["multi"].append(f"{tables.wav_index.get(rec['wav'], '?')} (looped, first of {len(rec['playlist'])})")
        tag = f"{tables.wav_index.get(rec['wav'], '?')}" if rec["wav"] is not None else "multi"
        if rec["wav"] is None:
            notes["multi"].append(tag)
            continue
        if rec["wav"] not in tables.wav_index:
            continue
        if rec["loop"] == 0:
            notes["oneShot"].append(tag)
            continue
        lo = max([rpm_lo] + [s for s, _e in rec["gates"].get(rpm, [])])
        hi = min([float("inf")] + [e for _s, e in rec["gates"].get(rpm, [])])
        if hi <= lo:
            continue
        # (A range's end is its first rpm out: its level is read just inside it, the loop gone half an rpm past it)
        top = max(lo, min(hi - 0.01, rpm_hi))
        xs = sorted(set(_curve_grid(lo, top, _points_on(tables, rec, rpm) or [(lo, 0, 0), (top, 0, 0)])) | set(np.linspace(lo, top, 9).tolist()))
        xs = [x for x in xs if x <= top]

        extra_db = track_gain_db(rec)
        by_rpm = rpm_gain(rec)

        def level(x: float, t: float, rec: dict[str, Any] = rec, extra_db: float = extra_db,
                  by_rpm: Callable[[float], float] = by_rpm) -> float:
            v = _auto_level_db(tables, rec, {**values0, rpm: x, "throttle": t})
            return v + extra_db + by_rpm(x) if v > -79.9 else v

        # Where it is loudest (a coarse search), then its curve over rpm there and over the throttle there: in dB the
        # curves on each parameter add, so the two make its whole level
        coarse = [(level(x, t), x, t) for x in xs[:: max(1, len(xs) // 8)] + [xs[-1]] for t in ts[::4]]
        peak, x_ref, t_ref = max(coarse)
        t_ref = float(ts[int(np.argmax([level(x_ref, t) for t in ts]))])
        g_db = np.array([level(x, t_ref) for x in xs])
        x_ref = float(xs[int(np.argmax(g_db))])
        s_db = np.array([level(x_ref, t) for t in ts])
        peak = float(max(g_db.max(), s_db.max()))
        # (`effects`: its tracks' EQ and reverb dry gains count, a track's +10 dB EQ bringing a quiet one in)
        fx = chain_effects(tables, rec["chain"], values0, curves_add=curves_add) if effects else None
        # A chain effect the throttle automates (the CAT04's masters' parametric EQ) is baked at the held throttle; its
        # chains over the pedal (`fxThrottle`) let the bake carry what it does to the loop's level in the throttle gain
        fx_t = [(float(t), chain_effects(tables, rec["chain"], {**values0, "throttle": float(t)}, curves_add=curves_add)) for t in FX_THROTTLE_STEPS] if effects else []
        if effects and distortion:
            # (`distortion`: held at the revs it is typically heard at, its gain's power-weighted log mean over its range,
            # and at its loudest throttle: a waveshaper's sound depends on how hard it is driven, and the tracks' EQ the
            # revs automate is heard there)
            w_x = np.array([10.0 ** (v / 10.0) if v > -79.9 else 0.0 for v in g_db]) * (np.array(xs) > 0)
            x_fx = float(np.exp(np.sum(w_x * np.log(np.maximum(xs, 1.0))) / w_x.sum())) if w_x.sum() > 0 else x_ref

            def driven(t: float, rec: dict[str, Any] = rec, x_fx: float = x_fx) -> list[dict[str, Any]]:
                at_t = {**values0, rpm: x_fx, "throttle": t}
                in_db = _auto_level_db(tables, rec, at_t, buses=False)
                return [{**s, "inDb": in_db} if s["kind"] == "distortion" else s for s in chain_effects(tables, rec["chain"], at_t, distortion=True, curves_add=curves_add)]
            fx = driven(t_ref)
            fx_t = [(float(t), driven(float(t))) for t in FX_THROTTLE_STEPS]
        fx_t = fx_t if any(st != fx for _t, st in fx_t) else []
        if peak + (effects_gain_db(fx) if fx else 0.0) < AUTO_SILENT_DB:
            notes["silent"].append(tag)
            continue
        s_db = s_db - peak
        pitched = bool(re.search(r"rpm", tables.param_name(rec["autopitchParam"]), re.I)) and rec["root"] > 0
        at = {**values0, "throttle": t_ref}
        st = _auto_pitch_st(tables, rec, {**at, rpm: x_ref}, bus_pitch, pitch_st)
        sts = [_auto_pitch_st(tables, rec, {**at, rpm: x}, bus_pitch, pitch_st) for x in xs]
        bent = max(sts) - min(sts) > 0.3
        if bent:
            notes["pitchCurve"].append(f"{tag}: {sts[0]:+.1f} to {sts[-1]:+.1f} st over {lo:.0f}-{top:.0f} rpm")
        g = [10.0 ** (v / 20.0) if v > -79.9 else 0.0 for v in g_db]
        item = {
            "sample": int(tables.wav_index[rec["wav"]]), "start": lo, "end": hi, "offset": rec["startOffsetPct"], "rootRaw": round(float(rec["root"]), 3),
            "xs": xs, "g": g, "s": np.array([10.0 ** (v / 20.0) if v > -79.9 else 0.0 for v in s_db]), "pitched": pitched,
            **({"fx": fx} if effects else {}),
            **({"fxT": fx_t} if fx_t else {}),
        }
        # The playback rate FMOD gives it over rpm (autopitch: rpm / root from 0 at the parameter's 0, times its pitch);
        # as a table where the player's rpm / key would not give it
        heard_x = [x for x, v in zip(xs, g) if v > 0.0]
        if pitched:
            item["root"] = float(rec["root"]) * 2.0 ** (-st / 12.0)
            wide = bool(heard_x) and (max(1.0, heard_x[0]) / item["root"] < 0.25 or heard_x[-1] / item["root"] > 4.0)
            if bent or wide:
                item["rate"] = [(x, max(0.0, x) / float(rec["root"]) * 2.0 ** (s / 12.0)) for x, s in zip(xs, sts)]
        else:
            item["root"] = x_ref
            item["rate"] = [(x, 2.0 ** (s / 12.0)) for x, s in zip(xs, sts)]
            notes["fixedRate"].append(f"{tag}: {lo:.0f}-{top:.0f} rpm at rate {2.0 ** (st / 12.0):.3f}")
        if in_step and "rate" in item:
            # (Its pitch at fixed points across its range, at both ends of the pedal: what its rate follows, whatever points
            # its table was sampled at)
            item["pitchSig"] = tuple(round(_auto_pitch_st(tables, rec, {**values0, rpm: float(x), "throttle": t}, bus_pitch, pitch_st), 3)
                                     for x in np.linspace(lo, top, 17) for t in (0.0, 1.0))
        items.append(item)
    if not any(it["pitched"] for it in items):
        raise ValueError("no instrument on it loops pitched by rpm")
    # One loop per voice the event starts: the instruments that play one recording at one pitch over the same ranges
    # from the same offset start together, so they are one voice at their amplitudes' sum (written as the nearest gain
    # over rpm times gain over throttle, the sum's first singular pair, all of one sign; exact where their throttle
    # curves are alike). Its layer is the end of the pedal it is louder at
    groups: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
    for it in items:
        rate_sig = tuple((round(x, 1), round(r, 4)) for x, r in it["rate"]) if "rate" in it else None
        groups.setdefault((it["sample"], round(it["root"], 1), rate_sig, it["start"], it["end"], it["offset"]), []).append(it)
    rises = lambda s: float(s[-1] ** 2 - s[0] ** 2)  # noqa: E731
    layers: dict[str, list[dict[str, Any]]] = {"on": [], "off": []}
    for (sample, *_k), insts in groups.items():
        xs_all = sorted({x for inst in insts for x in inst["xs"]} | {v for inst in insts for v in (inst["start"] - 0.5, inst["end"] + 0.5) if np.isfinite(v) and v >= 0})
        xs_all = [x for x in xs_all if x >= 0]
        parts = [np.outer([float(np.interp(x, inst["xs"], inst["g"])) if inst["start"] <= x < inst["end"] else 0.0 for x in xs_all], inst["s"]) for inst in insts]
        amp = sum(parts)
        u, sv, vt = np.linalg.svd(amp)
        gp, sp = np.abs(u[:, 0]) * sv[0], np.abs(vt[0])
        gx, st_ = gp * sp.max(), sp / max(1e-12, sp.max())
        if len(insts) > 1:
            fit = np.outer(gx, st_)
            heard = amp > amp.max() * 1e-2
            err = float(np.max(np.abs(20 * np.log10(np.maximum(fit[heard], 1e-12) / amp[heard])))) if heard.any() else 0.0
            if err > 1.0:
                notes["throttleFit"].append(f"{sample}: {len(insts)} tracks as one voice, within {err:.1f} dB")
        table = [(float(x), float(v)) for x, v in zip(xs_all, gx)]
        kept = [p for i, p in enumerate(table) if p[1] > 1e-6 or (i > 0 and table[i - 1][1] > 1e-6) or (i + 1 < len(table) and table[i + 1][1] > 1e-6)]
        if not kept:
            continue
        first = insts[0]
        layers["on" if rises(st_) >= 0 else "off"].append({
            "sample": sample, "root": float(first["root"]), "gain": kept, "throttle": _thin([(float(t), float(v)) for t, v in zip(ts, st_)]),
            "instances": len(insts), "offsetPct": min(inst["offset"] for inst in insts), "pitched": bool(first["pitched"]),
            # (`in_step`: when it starts and at what pitch, its instrument's own root with it: voices of one recording alike
            # in these are in step, merge_one_pitch_voices)
            **({"startKey": (first["start"], first["end"], first["offset"], first.get("pitchSig") or round(float(first["root"]), 1),
                             first["rootRaw"])} if in_step else {}),
            **({"rate": _thin(first["rate"], 1e-4)} if "rate" in first else {}),
            "energy": float(np.sum(gx ** 2)),
            # One voice: its copies' track chains, each with its energy over rpm and throttle
            **({"fx": [(float(np.sum(gx ** 2)), [(float(np.sum(part ** 2)), inst["fx"]) for part, inst in zip(parts, insts)])]} if effects else {}),
            # (and its copies' chains at each throttle step, where the throttle automates an effect on one)
            **({"fxThrottle": [(t, [(float(np.sum(gx ** 2)), [(float(np.sum(part ** 2)), dict(inst["fxT"])[t] if "fxT" in inst else inst["fx"])
                                                             for part, inst in zip(parts, insts)])]) for t in FX_THROTTLE_STEPS]}
               if any("fxT" in inst for inst in insts) else {}),
        })
    out: dict[str, Any] = {"masterDb": 0.0, "silent": notes["silent"], "layers": {}, "effectsNotApplied": [], "notes": notes,
                           "held": {k: v for k, v in values0.items() if k not in (rpm, "throttle")}}
    for name in ("on", "off"):
        recordings = []
        used_keys: set[float] = set()
        for rec in sorted(layers[name], key=lambda r: (r["root"], r["sample"])):
            root = round(rec["root"], 1)
            while root in used_keys:
                root += 0.5
            used_keys.add(root)
            if root != round(rec["root"], 1) and "rate" not in rec and rec["pitched"]:
                # Keyed apart from another loop: its rate as its own root gives it (another voice of one recording at
                # one pitch, as the event's two instruments are, keeps that pitch)
                xg = [x for x, _g in rec["gain"]]
                rec = {**rec, "rate": [(xg[0], xg[0] / rec["root"]), (xg[-1], xg[-1] / rec["root"])]}
            recordings.append({**rec, "root": root})
        # The layer's throttle gain is flat (each loop has its own); `blend`, its loops' throttle gains as their powers
        # add, is what the on/off blend elsewhere (turbo, transmission) follows
        total = sum(r["energy"] for r in recordings)
        blend = [(float(t), float(np.sqrt(sum(r["energy"] * _table_at(r["throttle"], t) ** 2 for r in recordings) / total)) if total > 0 else 0.0) for t in ts]
        out["layers"][name] = {"throttleGain": [(0.0, 1.0), (1.0, 1.0)], "blend": blend, "recordings": recordings}
    return out


def engine_rpm_shots(tables: FmodEventTables, ev_guid: bytes, held: dict[str, float] | None = None,
                     bus_pitch: bool = False, track_db: dict[str, float] | None = None,
                     track_rpm_db: dict[str, list[list[float]]] | None = None,
                     pitch_st: float = 0.0) -> tuple[list[dict[str, Any]], list[str]]:
    """The one-shots on an engine event's rpm sheet (`engineFromBank.rpmShots`): non-looping instruments the runtime plays
    once each time the revs enter their range, which auto_engine_view leaves out. Each autopitched one, with the
    parameters held as auto_engine_view holds them: its recording, its range, its root (its pitch counted in), its gain
    over rpm inside the range (at the throttle it is loudest at) and over the throttle (at the revs it is loudest at), in
    the event's own levels, and its tracks' effects (`fx`). Returns them and notes on the ones left out"""
    guid_of = {id(b): g.hex() for g, b in tables.buses.items()}
    pinfo: dict[str, dict[str, Any]] = {}
    for p in tables.params.values():
        pinfo.setdefault(p["name"], p)
    rpm = next((n for n in pinfo if re.fullmatch(r"rpms?", n, re.I)), None) or next((n for n in pinfo if re.search(r"rpm", n, re.I)), "rpms")
    values0 = {n: float(AUTO_HELD.get(n, p["min"])) for n, p in pinfo.items()}
    values0.update(held or {})
    rpm_hi = float(pinfo[rpm]["max"]) if rpm in pinfo else 20000.0
    shots: list[dict[str, Any]] = []
    notes: list[str] = []
    for rec in event_sheet_instruments(tables, ev_guid):
        if rec["loop"] != 0 or rec["wav"] is None or rec["wav"] not in tables.wav_index or not rec["gates"].get(rpm):
            continue
        idx = int(tables.wav_index[rec["wav"]])
        if not (re.search(r"rpm", tables.param_name(rec["autopitchParam"]), re.I) and rec["root"] > 0):
            notes.append(f"{idx}: not pitched by the revs")
            continue
        lo = max(s for s, _e in rec["gates"][rpm])
        hi = min(e for _s, e in rec["gates"][rpm])
        top = max(lo, min(hi - 0.5, rpm_hi))
        extra_db = sum(db for key, db in (track_db or {}).items() for b in rec["chain"] if guid_of.get(id(b), "").startswith(key))
        by_rpm = _track_rpm_gain(rec, track_rpm_db, guid_of)

        def level(x: float, t: float, rec: dict[str, Any] = rec, extra_db: float = extra_db,
                  by_rpm: Callable[[float], float] = by_rpm) -> float:
            v = _auto_level_db(tables, rec, {**values0, rpm: x, "throttle": t})
            return v + extra_db + by_rpm(x) if v > -79.9 else v

        xs = sorted({round(float(x), 1) for x in _curve_grid(lo, top, _points_on(tables, rec, rpm) or [(lo, 0, 0), (top, 0, 0)])}
                    | {round(float(x), 1) for x in np.linspace(lo, top, 17)})
        xs = [x for x in xs if lo <= x <= top]
        ts = np.array(sorted({round(float(t), 4) for t in np.linspace(0.0, 1.0, 41)}
                             | {round(float(p[0]), 4) for p in _points_on(tables, rec, "throttle") if 0.0 <= p[0] <= 1.0}
                             | {round(v, 4) for s, e in rec["gates"].get("throttle", []) for v in (s, s - 0.001, e, e - 0.001) if 0.0 <= v <= 1.0}))
        coarse = [(level(x, t), x, t) for x in xs[:: max(1, len(xs) // 8)] + [xs[-1]] for t in ts[::4]]
        peak, x_ref, t_ref = max(coarse)
        t_ref = float(ts[int(np.argmax([level(x_ref, t) for t in ts]))])
        g_db = np.array([level(x, t_ref) for x in xs])
        x_ref = float(xs[int(np.argmax(g_db))])
        s_db = np.array([level(x_ref, t) for t in ts])
        peak = float(max(g_db.max(), s_db.max()))
        if peak < AUTO_SILENT_DB:
            notes.append(f"{idx}: silent")
            continue
        at = {**values0, rpm: x_ref, "throttle": t_ref}
        root = float(rec["root"]) * 2.0 ** (-_auto_pitch_st(tables, rec, at, bus_pitch, pitch_st) / 12.0)
        shots.append({
            "sample": idx, "range": (float(lo), float(hi)), "root": root,
            "gain": [(x, _db_to_gain(v)) for x, v in zip(xs, g_db)],
            "throttle": _thin([(float(t), _db_to_gain(v - peak)) for t, v in zip(ts, s_db)]),
            "fx": chain_effects(tables, rec["chain"], at),
        })
    return shots, notes


def _thin(table: list[tuple[float, float]], tol: float = 1e-3) -> list[tuple[float, float]]:
    """A table without the points its neighbours' line gives to within `tol`"""
    out = list(table[:1])
    for i in range(1, len(table) - 1):
        (x0, y0), (x1, y1), (x2, y2) = out[-1], table[i], table[i + 1]
        if abs(y0 + (y2 - y0) * (x1 - x0) / max(1e-9, x2 - x0) - y1) > tol:
            out.append(table[i])
    return out + list(table[-1:]) if len(table) > 1 else out


def _event_recordings(tables: FmodEventTables, name: str) -> list[dict[str, Any]]:
    """The recordings an event plays (by the bank's GUIDs.txt name), each with its instrument, the sheet ranges it plays
    in, and `of`: the multi instrument it is one of (a playlist), if any. [] for an event the bank hasn't got"""
    try:
        ev = tables.event(name)
    except ValueError:
        return []
    out = []
    for rec in event_sheet_instruments(tables, ev):
        if rec["wav"] is not None and rec["wav"] in tables.wav_index:
            out.append({"sample": int(tables.wav_index[rec["wav"]]), "inst": rec, "of": None})
        for g in rec["playlist"]:
            sub = tables.insts.get(g)
            if sub is not None and sub["wav"] is not None and sub["wav"] in tables.wav_index:
                out.append({"sample": int(tables.wav_index[sub["wav"]]), "inst": sub, "of": rec})
    # The events' timelines: an instrument on no parameter sheet (a skid's or a horn's loop) is in no sheet's list
    on_sheets = {r["inst"].get("guid") for r in out}
    master = tables.events[ev]["master"]
    in_playlists = {g for inst in tables.insts.values() for g in inst["playlist"]}
    for g, inst in tables.insts.items():
        if g in on_sheets or g in in_playlists or _bus_chain(tables, inst["bus"], master) is None:
            continue
        if inst["wav"] is not None and inst["wav"] in tables.wav_index:
            out.append({"sample": int(tables.wav_index[inst["wav"]]), "inst": {**inst, "guid": g, "gates": {}}, "of": None})
        for sg in inst["playlist"]:
            sub = tables.insts.get(sg)
            if sub is not None and sub["wav"] is not None and sub["wav"] in tables.wav_index:
                out.append({"sample": int(tables.wav_index[sub["wav"]]), "inst": sub, "of": inst})
    return out


def auto_event_sounds(tables: FmodEventTables, samples: list[dict[str, Any]], boost: float, engine: set[int]) -> dict[str, Any]:
    """The config's other sounds (as auto_config names them) from the bank's events instead of sample names: the skid,
    traction control, transmission, turbo and limiter loops and the gear, backfire and blow-off one-shots, each from the
    event AC plays it with. A recording the engine events play (`engine`) is never one of them. A bank whose
    transmission event plays nothing gets no gearbox whine made up from its engine (`deriveTransmission` false)"""
    by_index = {int(s["index"]): s for s in samples}
    spec = lambda i: f"{by_index[i]['name']}#{i}"  # noqa: E731
    long_enough = lambda i, s=0.6: i in by_index and by_index[i]["seconds"] >= s and i not in engine  # noqa: E731
    cfg: dict[str, Any] = {}
    skid = {v: [r["sample"] for r in _event_recordings(tables, f"skid_{v}") if long_enough(r["sample"])] for v in ("int", "ext")}
    if skid["int"] or skid["ext"]:
        cfg["skid"] = {v: spec((skid[v] or skid["ext" if v == "int" else "int"])[0]) for v in ("int", "ext")}
    tc = [r["sample"] for v in ("int", "ext") for r in _event_recordings(tables, f"tractioncontrol_{v}") if long_enough(r["sample"])]
    if tc:
        cfg["tractionControl"] = spec(tc[0])
    # The transmission: the recording pitched by the road speed over the widest range (its root the speed it plays at
    # its own pitch, the player's key for it)
    trans = _event_recordings(tables, "transmission")
    cfg["deriveTransmission"] = False
    cfg["deriveBackfires"] = False
    pitched = [r for r in trans if r["of"] is None and long_enough(r["sample"]) and r["inst"]["root"] > 1.0
               and re.search(r"drivetrain|speed", tables.param_name(r["inst"]["autopitchParam"]), re.I)]
    if pitched:
        def span(r: dict[str, Any]) -> float:
            rngs = [e - s for k, v in r["inst"]["gates"].items() if re.search(r"drivetrain|speed", k, re.I) for s, e in v]
            return min([min(x, 1000.0) for x in rngs] or [1000.0])

        best = max(pitched, key=span)
        key = round(float(best["inst"]["root"]) * 2.0 ** (-best["inst"]["pitch"] / 12.0), 1)
        cfg["transmission"] = [{"layer": "on", "drivetrainSpeed": key, "sample": spec(best["sample"]), "rms": 0.03},
                               {"layer": "off", "drivetrainSpeed": key, "sample": spec(best["sample"]), "rms": 0.022}]
    turbo = _event_recordings(tables, "turbo")
    if boost > 0:
        loops = [r for r in turbo if r["of"] is None and r["inst"]["loop"] != 0 and long_enough(r["sample"])]
        if loops:
            t = spec(max(loops, key=lambda r: by_index[r["sample"]]["seconds"])["sample"])
            cfg["turbo"] = [{"layer": "on", "boost": round(boost, 2), "sample": t}, {"layer": "off", "boost": round(boost, 2), "sample": t}]
    oneshots: dict[str, list[str]] = {}
    # Blow-off: a one-shot of the turbo event, on its bov parameter
    bov = [r["sample"] for r in turbo if (r["of"] is not None or r["inst"]["loop"] == 0 or any(re.search(r"bov", k, re.I) for k in r["inst"].get("gates", {})))
           and r["sample"] in by_index and r["sample"] not in engine]
    if bov:
        oneshots["blowoff"] = [spec(bov[0])]
    # Gear changes: the state sheet's upper half is an up-shift, its lower half a down-shift (gear_int first, the
    # cockpit's, which the player plays in both views; gear_ext's where the bank has no cockpit one)
    for ev in ("gear_int", "gear_ext"):
        rs = [r for r in _event_recordings(tables, ev) if r["sample"] in by_index and r["sample"] not in engine]
        if not rs:
            continue

        def state(r: dict[str, Any]) -> float | None:
            g = (r["of"] or r["inst"]).get("gates", {}).get("state")
            return None if not g else g[0][0]

        ups = [spec(r["sample"]) for r in rs if (state(r) or 0.0) >= 0.5 or state(r) is None]
        downs = [spec(r["sample"]) for r in rs if state(r) is not None and state(r) < 0.5]
        if ups:
            oneshots["gear_up"] = list(dict.fromkeys(ups))[:4]
        oneshots["gear_down"] = list(dict.fromkeys(downs or ups))[:4]
        break
    for view in ("int", "ext"):
        fires = list(dict.fromkeys(spec(r["sample"]) for r in _event_recordings(tables, f"backfire_{view}")
                                   if r["sample"] in by_index and r["sample"] not in engine and by_index[r["sample"]]["seconds"] < 4))
        if fires:
            oneshots[f"backfire_{view}"] = fires[:8]
    if oneshots:
        cfg["oneshots"] = oneshots
    if "backfire_ext" in oneshots:
        cfg["shiftFallbackSample"] = oneshots["backfire_ext"][0]
    lim = [r["sample"] for r in _event_recordings(tables, "limiter") if long_enough(r["sample"], 0.5)]
    if lim:
        cfg["limiterFallbackSample"] = spec(max(lim, key=lambda i: by_index[i]["seconds"]))
    return cfg


def auto_config_from_events(path: Path, samples: list[dict[str, Any]], limiter: float, idle: float, boost: float,
                            source: str) -> dict[str, Any]:
    """An automatic config from the bank's events (see above): the engine per view from engine_int and engine_ext
    (`engineFromBank` with each view's mix made here), the other sounds from theirs. Raises ValueError when the bank
    has no engine event whose instruments loop with rpm"""
    tables = FmodEventTables(path, FMOD_VOLUME_CAP_DB)
    events = engine_events(tables)
    if not events:
        raise ValueError("no engine events")
    keep = {int(s["index"]) for s in samples}
    mixes: dict[str, dict[str, Any]] = {}
    problems = []
    for view, ev in events.items():
        try:
            mix = auto_engine_view(tables, ev, multi_loops=True, wrapped_loops=True)
        except ValueError as err:
            problems.append(f"{tables.event_paths.get(ev, view)}: {err}")
            continue
        for layer in mix["layers"].values():
            layer["recordings"] = [r for r in layer["recordings"] if r["sample"] in keep]
        if any(r["pitched"] for layer in mix["layers"].values() for r in layer["recordings"]):
            mixes[view] = mix
    if not mixes:
        raise ValueError("; ".join(problems) or "its engine events play no recording the bank holds")
    names = {v: tables.event_paths.get(events[v], f"engine_{v}").rsplit("/", 1)[-1] for v in mixes}
    # A bank with one engine event plays it in both views
    for view in ("int", "ext"):
        if view not in mixes:
            other = "ext" if view == "int" else "int"
            mixes[view], names[view] = mixes[other], names[other]
    engine = {r["sample"] for mix in mixes.values() for layer in mix["layers"].values() for r in layer["recordings"]}
    span = max(1000.0, limiter - idle)
    cfg: dict[str, Any] = {
        "sourceDescription": source,
        "rawPcm16": True,
        "limiterRpm": limiter,
        "idleRpm": idle,
        "engineFromBank": {**{v: {"event": names[v], "mix": mixes[v]} for v in ("int", "ext")}, "foldStereo": True},
        "lift": {"popMinRpm": int(idle + 0.7 * span), "crackleMinRpm": int(idle + 0.8 * span), "downshiftPopChance": 0.3},
        **auto_event_sounds(tables, samples, boost, engine),
    }
    return cfg


def _mix_samples(cfg: dict[str, Any]) -> set[int]:
    """The recordings an automatic config's engine mixes play (by index)"""
    views = cfg.get("engineFromBank", {})
    return {int(r["sample"]) for v in ("int", "ext") if "mix" in views.get(v, {}) for layer in views[v]["mix"]["layers"].values() for r in layer["recordings"]}


def config_samples(cfg: Any) -> set[str]:
    """Every sample an automatic config names ("<name>#<index>"), wherever in it"""
    if isinstance(cfg, dict):
        return set().union(*(config_samples(v) for k, v in cfg.items() if k != "sourceDescription"))
    if isinstance(cfg, list):
        return set().union(*(config_samples(v) for v in cfg))
    return {cfg} if isinstance(cfg, str) and re.search(r"#\d+$", cfg) else set()


def _unreadable_bank(path: Path) -> str:
    """Why a bank holds nothing fsb5 reads, in words"""
    return f"{path.name} holds no sound samples of its own"


def port_auto(banks: list[Path], out_dir: Path, limiter: float, idle: float, boost: float, source: str,
              ffmpeg: str | None) -> dict[str, Any]:
    """An automatic config's port (--auto), from the first of `banks` whose engine it finds: by the bank's engine events
    as they mix it (auto_config_from_events), else by its sample names, else by the recordings its engine events play
    one per speed band. A sample that can't be decoded is left out and the config made again without it; what stopped
    each bank is in the error when none does"""
    problems: list[str] = []
    for path in banks:
        try:
            bank = LazyBank(path, ffmpeg, True)
        except ValueError:
            problems.append(_unreadable_bank(path))
            continue
        except OSError as err:
            problems.append(f"{path.name} couldn't be opened ({err.strerror or err})")
            continue
        samples = sample_list(bank.items)
        left_out: set[int] = set()
        cfg = None
        # How the engine loops were found: the bank's engine events' own mix, else the samples' names, else one
        # recording per speed band of those the engine events play
        planned = "mix"
        while cfg is None:
            kept = [s for s in samples if s["index"] not in left_out]
            try:
                if planned == "mix":
                    cfg = auto_config_from_events(path, kept, limiter, idle, boost, source or path.name)
                else:
                    loops = None if planned == "names" else event_engine_loops(path, kept, limiter, idle)
                    cfg = auto_config(kept, limiter, idle, boost, source or path.name, loops=loops)
            except Exception as err:
                if planned == "mix":
                    # A bank whose events can't be read (no GUIDs.txt naming them, an FMOD layout this port doesn't know)
                    why = str(err) if isinstance(err, ValueError) else f"{type(err).__name__}: {err}"
                    print(f"  {path.name}: its engine events couldn't be followed ({why}): its sample names say which samples are the engine", file=sys.stderr)
                    planned = "names"
                    continue
                if isinstance(err, MemoryError):
                    raise
                if not isinstance(err, ValueError):
                    # Its tables are damaged: the car's next bank may be sound
                    problems.append(f"{path.name}: its engine events can't be read ({type(err).__name__}: {err})")
                    break
                if planned == "names":
                    # Names that say nothing ("0000"…, FMOD Studio's builds leave them out): the events' own loops
                    print(f"  {path.name}: {err}: its engine events say which samples are the engine", file=sys.stderr)
                    planned = "events"
                    continue
                problems.append(f"{path.name}: {err}, nor do its engine events play any")
                break
            try:
                for spec in sorted(config_samples(cfg)):
                    bank.get(spec)
                for idx in sorted(_mix_samples(cfg)):
                    bank.get(idx)
            except SampleError as err:
                print(f"  {path.name}: {err}: left out", file=sys.stderr)
                left_out.add(err.index)
                cfg = None
        if cfg is None:
            continue
        cfg.update(outDir=str(out_dir.resolve()), intBank=str(path))
        codec = {int(f.header.mode) for f, _ in bank.items}
        how = {"mix": "its engine events' own mix", "names": "sample names", "events": "its engine events"}[planned]
        print(f"[port_ac_bank] automatic config for {path.name} (engine loops by {how}"
              f"{', FADPCM' if FSB5_FADPCM in codec else ''}):", file=sys.stderr)
        names = {int(s["index"]): s["name"] for s in samples}
        for view in ("int", "ext"):
            for layer in ("on", "off"):
                if planned == "mix":
                    recs = cfg["engineFromBank"][view]["mix"]["layers"][layer]["recordings"]
                    rows = ", ".join(f"{r['root']:g}{'' if 'rate' not in r else ' (rate table)' if r['pitched'] else ' (fixed)'} {names[r['sample']]}#{r['sample']}" for r in recs)
                    print(f"  {view} {layer} ({cfg['engineFromBank'][view]['event']}): {rows}", file=sys.stderr)
                else:
                    rows = ", ".join(f"{a['rpm']} {a['sample']}" for a in cfg["engine"][view][layer])
                    print(f"  {view} {layer}: {rows}", file=sys.stderr)
        return port_car("auto", cfg, ffmpeg, bank=bank)
    raise ValueError("; ".join(problems) or "no bank")


def expand_variants(car_id: str, cfg: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """A config with `variants` (one car, a bank per team: F1 2007) is one port per variant, each the config with the
    variant's keys over it and its sound in a folder of its own (`outDir`/<variant>)"""
    if "variants" not in cfg:
        return [(car_id, cfg)]
    base = {k: v for k, v in cfg.items() if k != "variants"}
    return [
        (f"{car_id}/{name}", {**base, **over, "outDir": f"{cfg['outDir']}/{name}"})
        for name, over in cfg["variants"].items()
    ]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--list", metavar="BANK", help="List all FSB5 samples inside an FMOD .bank file")
    ap.add_argument("--auto", metavar="BANK", nargs="+", help="Port a bank with no car_configs.json entry, by its sample "
                    "names (with --out, --limiter and --idle); with several, the first that names engine loops")
    ap.add_argument("--out", type=Path, help="--auto: the folder to write the sound bank into")
    ap.add_argument("--limiter", type=float, help="--auto: the car's limiter (rpm)")
    ap.add_argument("--idle", type=float, default=1000.0, help="--auto: the car's idle (rpm, default 1000)")
    ap.add_argument("--boost", type=float, default=0.0, help="--auto: the turbo's full boost (bar), 0 for none")
    ap.add_argument("--source", default="", help="--auto: where the sound came from, for the manifest")
    ap.add_argument("--auto-plan", metavar="SAMPLES.json", help="Print the config --auto would make from a sample list "
                    "(as --list prints it), with --limiter and --idle, without porting anything")
    ap.add_argument("--inspect", metavar="BANK", help="Inspect FMOD PMLB RPM intervals and autopitch roots")
    ap.add_argument("--car", help="Port a single car ID from car_configs.json")
    ap.add_argument("--all", action="store_true", help="Port all configured cars in car_configs.json")
    ap.add_argument("--ffmpeg", default=FFMPEG_DEFAULT, help="Path to ffmpeg binary; 'none': the built-in codec "
                    "(soundfile), with no ffmpeg or libvorbis")
    ap.add_argument("--failure", type=Path, help="--auto: where to write, in one sentence, why the bank couldn't be "
                    "ported (the importer's warning)")
    ap.add_argument("--banks-dir", type=Path, default=BANKS_ROOT, help="Base folder for relative bank paths (default: $AC_BANKS_DIR or ~/Downloads)")
    args = ap.parse_args()

    if args.list:
        meta = list_bank_samples(args.list)
        print(json.dumps(meta, indent=2))
        return

    if args.inspect:
        pmlb = inspect_fmod_pmlb(args.inspect)
        print(json.dumps(pmlb, indent=2))
        return

    if args.auto_plan:
        samples = json.loads(Path(args.auto_plan).read_text(encoding="utf-8"))
        print(json.dumps(auto_config(samples, args.limiter or 8000, args.idle, args.boost), indent=1))
        return

    if args.auto:
        if not args.out or not args.limiter:
            raise SystemExit("--auto needs --out <folder> and --limiter <rpm>")
        ffmpeg = None if args.ffmpeg.strip().lower() in ("", "none") else args.ffmpeg
        try:
            summary = port_auto([Path(b).resolve() for b in args.auto], args.out, args.limiter, args.idle, args.boost,
                                args.source, ffmpeg)
        except Exception as err:
            # One sentence for the importer's log instead of a traceback: the car is packaged with a game car's sound
            why = str(err) if isinstance(err, ValueError) else f"{type(err).__name__}: {err}"
            print(f"  the sound bank couldn't be ported: {why}", file=sys.stderr)
            if args.failure:
                args.failure.write_text(why, encoding="utf-8")
            else:
                # The last word of a run on its own, the line the launcher shows (the importer, which passes
                # --failure, carries on with a game car's sound)
                print(f"failed: the sound bank couldn't be ported: {why}", file=sys.stderr)
            sys.exit(1)
        print(json.dumps(summary, indent=2))
        return

    configs: dict[str, Any] = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    if args.car:
        if args.car not in configs:
            raise SystemExit(f"Unknown car '{args.car}'. Available: {', '.join(configs.keys())}")
        summaries = [port_car(vid, vcfg, args.ffmpeg, args.banks_dir) for vid, vcfg in expand_variants(args.car, configs[args.car])]
        print(json.dumps(summaries[0] if len(summaries) == 1 else summaries, indent=2))
        return

    if args.all:
        summaries = []
        for cid, cfg in ((vid, vcfg) for car, car_cfg in configs.items() for vid, vcfg in expand_variants(car, car_cfg)):
            print(f"[port_ac_bank] Porting {cid} -> {cfg['outDir']} ...", file=sys.stderr)
            s = port_car(cid, cfg, args.ffmpeg, args.banks_dir)
            summaries.append(s)
            print(
                f"  done: {s['totalMB']:.2f} MB ({s['filesWritten']} files, {s['samplesUsed']} raw samples, max jump={s['maxBoundaryJump']})",
                file=sys.stderr,
            )
        print(json.dumps(summaries, indent=2))
        return

    ap.print_help()


def _stopped(why: str) -> None:
    """A run's end on a failure: the `failed:` line the launcher shows for a run on its own; under the importer, which
    passes --failure and carries on with a game car's sound, the file it reads instead (a `failed:` line there would
    stand as the reason for a later, unrelated failure)"""
    if "--failure" in sys.argv:
        i = sys.argv.index("--failure")
        if i + 1 < len(sys.argv):
            Path(sys.argv[i + 1]).write_text(why, encoding="utf-8")
        print(f"  {why}", file=sys.stderr)
    else:
        print(f"failed: {why}", file=sys.stderr)
    sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except SystemExit as err:
        if isinstance(err.code, str):
            # A stop in plain words (a car or an option it doesn't know)
            _stopped(err.code)
        if err.code not in (None, 0, 1):
            _stopped("the command line wasn't understood: the usage above says what it takes")
        raise
    except Exception as err:
        traceback.print_exc()
        if isinstance(err, MemoryError):
            _stopped("the computer ran out of memory reading it")
        if isinstance(err, OSError) and err.errno == errno.ENOSPC:
            _stopped("the disk is full: free some space, then convert it again")
        _stopped(f"{type(err).__name__}: {err}")
