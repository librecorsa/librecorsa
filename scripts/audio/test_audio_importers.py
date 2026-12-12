#!/usr/bin/env python3
"""Unit tests for scripts/audio/port_ac_bank.py and scripts/audio/port_ego_bdl.py."""

from __future__ import annotations

import io
import os
import struct
import sys
import tempfile
import unittest
import wave
import zlib
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import fsb5
import numpy as np

AUDIO_DIR = Path(__file__).resolve().parent
if str(AUDIO_DIR) not in sys.path:
    sys.path.insert(0, str(AUDIO_DIR))

import port_ac_bank as ac  # noqa: E402
import port_ego_bdl as ego  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers to build minimal valid / malformed FSB5 containers, RIFF banks, WAVs, and EGO BDLs
# ---------------------------------------------------------------------------

def _build_fsb5_container(
    samples: list[tuple[bytes, int, int, int]],
    mode: int,
    *,
    version: int = 1,
) -> bytes:
    """Build a minimal valid FSB5 container.

    samples: list of (raw_pcm_bytes, num_frames, channels, freq_code)
    freq_code: 9 -> 48000 Hz, 8 -> 44100 Hz.
    """
    sample_headers = bytearray()
    data_blob = bytearray()
    for raw_bytes, num_frames, channels, freq_code in samples:
        # Align each sample's dataOffset to 16 bytes
        while len(data_blob) % 16 != 0:
            data_blob.append(0)
        offset_units = len(data_blob) // 16
        ch_bit = 1 if channels == 2 else 0
        packed = (
            (0 & 1)
            | ((freq_code & 0xF) << 1)
            | ((ch_bit & 1) << 5)
            | ((offset_units & 0xFFFFFFF) << 6)
            | ((num_frames & 0x3FFFFFFF) << 34)
        )
        sample_headers += struct.pack("<Q", packed)
        data_blob += raw_bytes

    hdr = struct.pack(
        "<4sIIIIII8s16s8s",
        b"FSB5",
        version,
        len(samples),
        len(sample_headers),
        0,  # nameTableSize
        len(data_blob),
        mode,
        b"\x00" * 8,
        b"\x00" * 16,
        b"\x00" * 8,
    )
    if version == 0:
        hdr += struct.pack("<I", 0)
    return hdr + bytes(sample_headers) + bytes(data_blob)


def _riff_chunk(cid: bytes, payload: bytes) -> bytes:
    pad = b"\x00" if len(payload) & 1 else b""
    return cid + struct.pack("<I", len(payload)) + payload + pad


def _riff_list(list_type: bytes, body: bytes) -> bytes:
    return _riff_chunk(b"LIST", list_type + body)


def _build_wav(audio_format: int, channels: int, sr: int, bits: int, pcm: bytes, *, fmt_extra: bytes = b"") -> bytes:
    block_align = channels * (bits // 8)
    byte_rate = sr * block_align
    fmt = struct.pack("<HHIIHH", audio_format, channels, sr, byte_rate, block_align, bits) + fmt_extra
    body = b"WAVE" + _riff_chunk(b"fmt ", fmt) + _riff_chunk(b"data", pcm)
    return _riff_chunk(b"RIFF", body)


def _build_egoe_block(
    pcm_i16: np.ndarray,
    *,
    sr: int = 48000,
    version: int = 119,
    curves: bytes = b"",
    rpm_table: np.ndarray | None = None,
    grains: np.ndarray | None = None,
) -> bytes:
    header = bytearray(72)
    header[0:4] = b"egoe"
    struct.pack_into("<I", header, 4, version)
    struct.pack_into("<I", header, 52, sr)
    struct.pack_into("<I", header, 68, len(curves))

    if rpm_table is None:
        rpm_table = np.linspace(4000.0, 12000.0, 16, dtype="<f4")
    if grains is None:
        grains = np.linspace(0.0, float(len(pcm_i16)), 20, dtype="<f8")

    pcm_bytes = np.asarray(pcm_i16, dtype="<i2").tobytes()
    rpm_bytes = np.asarray(rpm_table, dtype="<f4").tobytes()
    grain_bytes = np.asarray(grains, dtype="<f8").tobytes()
    return (
        bytes(header)
        + curves
        + struct.pack("<I", len(pcm_i16))
        + pcm_bytes
        + struct.pack("<I", len(rpm_table))
        + rpm_bytes
        + struct.pack("<I", len(grains))
        + grain_bytes
    )


def _build_bdl(blocks: list[bytes], *, version: int = 119, prefix: bytes = b"") -> bytes:
    return b"bndl" + struct.pack("<I", version) + prefix + b"".join(blocks)


# ---------------------------------------------------------------------------
# 1. FSB5 container index alignment & FmodEventTables bounds
# ---------------------------------------------------------------------------

class TestFsb5ContainerAlignment(unittest.TestCase):
    def test_failed_container_preserves_index_alignment_and_ignores_spurious_magic(self) -> None:
        # Container 0: valid FSB5 header with unsupported mode 99 -> fails fsb5.FSB5(), records 0 placeholder
        failed_c0 = _build_fsb5_container([(b"\x00" * 32, 16, 1, 9)], mode=99)
        # Container 1: valid PCM16 with 2 samples; sample 0's PCM payload contains spurious b"FSB5"
        s0_pcm = b"FSB5" + b"\x11\x22" * 14  # 32 bytes = 16 frames mono PCM16
        s1_pcm = b"\x33\x44" * 16
        valid_c1 = _build_fsb5_container([(s0_pcm, 16, 1, 9), (s1_pcm, 16, 1, 9)], mode=2)

        # Build RIFF bank with spurious b"FSB5" in metadata, WAVS table, and SND  list
        guid_c0_s0 = bytes([0xA0] * 16)
        guid_c1_s0 = bytes([0xB0] * 16)
        guid_c1_s1 = bytes([0xB1] * 16)
        guid_c1_oob = bytes([0xB2] * 16)
        guid_c2_oob = bytes([0xC0] * 16)

        def wav_entry(guid: bytes, container: int, subsound: int) -> bytes:
            return _riff_chunk(b"WAV ", guid + struct.pack("<HHHH", 0, container, 0, subsound))

        wavs_list = _riff_list(
            b"WAVS",
            wav_entry(guid_c0_s0, 0, 0)
            + wav_entry(guid_c1_s0, 1, 0)
            + wav_entry(guid_c1_s1, 1, 1)
            + wav_entry(guid_c1_oob, 1, 2)
            + wav_entry(guid_c2_oob, 2, 0),
        )
        # Spurious b"FSB5" bytes outside any real container (must NOT add a 0 placeholder)
        spurious_chunk = _riff_chunk(b"INFO", b"prefix FSB5_not_a_header suffix")
        snd_payload = failed_c0 + b"FSB5xxxx" + valid_c1
        snd_list = _riff_list(b"SND ", snd_payload)
        bank_bytes = _riff_chunk(b"RIFF", b"FEV " + spurious_chunk + wavs_list + snd_list)

        with tempfile.TemporaryDirectory() as td:
            bank_path = Path(td) / "test.bank"
            bank_path.write_bytes(bank_bytes)
            ac._FSB5_COUNTS.pop(str(bank_path.resolve()), None)

            items, _ = ac.load_fsbs_from_bank(bank_path)
            self.assertEqual(len(items), 2)
            self.assertEqual(ac.fsb5_container_counts(bank_path), [0, 2])

            tables = ac.FmodEventTables(bank_path)
            self.assertNotIn(guid_c0_s0, tables.wav_index)
            self.assertEqual(tables.wav_index[guid_c1_s0], 0)
            self.assertEqual(tables.wav_index[guid_c1_s1], 1)
            self.assertNotIn(guid_c1_oob, tables.wav_index)
            self.assertNotIn(guid_c2_oob, tables.wav_index)

    def test_middle_failed_container_does_not_alias_adjacent(self) -> None:
        c0 = _build_fsb5_container([(b"\x01\x00" * 8, 8, 1, 9), (b"\x02\x00" * 8, 8, 1, 9)], mode=2)
        c1_failed = _build_fsb5_container([(b"\x00" * 16, 8, 1, 9)], mode=77)
        c2 = _build_fsb5_container([(b"\x03\x00" * 8, 8, 1, 9)], mode=2)

        g0 = bytes([1] * 16)
        g1 = bytes([2] * 16)
        g2 = bytes([3] * 16)

        def wav_entry(guid: bytes, container: int, subsound: int) -> bytes:
            return _riff_chunk(b"WAV ", guid + struct.pack("<HHHH", 0, container, 0, subsound))

        wavs_list = _riff_list(b"WAVS", wav_entry(g0, 0, 1) + wav_entry(g1, 1, 0) + wav_entry(g2, 2, 0))
        snd_list = _riff_list(b"SND ", c0 + c1_failed + c2)
        bank_bytes = _riff_chunk(b"RIFF", b"FEV " + wavs_list + snd_list)

        with tempfile.TemporaryDirectory() as td:
            bank_path = Path(td) / "mid_fail.bank"
            bank_path.write_bytes(bank_bytes)
            ac._FSB5_COUNTS.pop(str(bank_path.resolve()), None)

            items, _ = ac.load_fsbs_from_bank(bank_path)
            self.assertEqual(len(items), 3)
            self.assertEqual(ac.fsb5_container_counts(bank_path), [2, 0, 1])

            tables = ac.FmodEventTables(bank_path)
            self.assertEqual(tables.wav_index[g0], 1)
            self.assertNotIn(g1, tables.wav_index)
            self.assertEqual(tables.wav_index[g2], 2)


# ---------------------------------------------------------------------------
# 2. FSB5 PCM WAV codec decoding
# ---------------------------------------------------------------------------

class TestDecodeSamplePcmFormats(unittest.TestCase):
    def test_fsb5_pcm8_pcm16_pcm24_pcm32_pcmfloat(self) -> None:
        # Known mono test values in [-1, 1)
        ref = np.array([0.0, 0.5, -0.5, 0.25, -0.75, 0.125, -0.25, 0.0], dtype=np.float32)

        # PCM8 (unsigned 8-bit: 128 = 0.0)
        pcm8_bytes = np.clip(np.round(ref * 128.0 + 128.0), 0, 255).astype(np.uint8).tobytes()
        f8 = fsb5.FSB5(_build_fsb5_container([(pcm8_bytes, len(ref), 1, 9)], mode=1))
        x8, sr8 = ac.decode_sample(f8, f8.samples[0], target_sr=48000, ffmpeg=None)
        self.assertEqual(sr8, 48000)
        np.testing.assert_allclose(x8[:, 0], ref, atol=1.0 / 128.0)

        # PCM16 (signed 16-bit)
        pcm16_bytes = np.round(ref * 32768.0).astype("<i2").tobytes()
        f16 = fsb5.FSB5(_build_fsb5_container([(pcm16_bytes, len(ref), 1, 9)], mode=2))
        x16, _ = ac.decode_sample(f16, f16.samples[0], target_sr=48000, ffmpeg=None)
        np.testing.assert_allclose(x16[:, 0], ref, atol=1e-4)

        # raw_pcm16 stereo
        stereo = np.stack([ref, -ref], axis=1)
        stereo_bytes = np.round(stereo * 32768.0).astype("<i2").tobytes()
        f16s = fsb5.FSB5(_build_fsb5_container([(stereo_bytes, len(ref), 2, 9)], mode=2))
        x16s, _ = ac.decode_sample(f16s, f16s.samples[0], target_sr=48000, ffmpeg=None, raw_pcm16=True)
        self.assertEqual(x16s.shape, (len(ref), 2))
        np.testing.assert_allclose(x16s, stereo, atol=1e-4)

        # PCM24 (signed 24-bit LE)
        i24 = np.round(ref * 8388608.0).astype(np.int32)
        u24 = np.where(i24 < 0, i24 + 0x1000000, i24)
        pcm24_bytes = b"".join(struct.pack("<I", int(v))[:3] for v in u24)
        f24 = fsb5.FSB5(_build_fsb5_container([(pcm24_bytes, len(ref), 1, 9)], mode=3))
        x24, _ = ac.decode_sample(f24, f24.samples[0], target_sr=48000, ffmpeg=None)
        np.testing.assert_allclose(x24[:, 0], ref, atol=1e-6)

        # PCM32 (signed 32-bit LE)
        pcm32_bytes = np.round(ref.astype(np.float64) * 2147483648.0).astype("<i4").tobytes()
        f32i = fsb5.FSB5(_build_fsb5_container([(pcm32_bytes, len(ref), 1, 9)], mode=4))
        x32i, _ = ac.decode_sample(f32i, f32i.samples[0], target_sr=48000, ffmpeg=None)
        np.testing.assert_allclose(x32i[:, 0], ref, atol=1e-6)

        # PCMFLOAT (IEEE 32-bit float)
        pcmf_bytes = ref.astype("<f4").tobytes()
        ff = fsb5.FSB5(_build_fsb5_container([(pcmf_bytes, len(ref), 1, 9)], mode=5))
        xf, _ = ac.decode_sample(ff, ff.samples[0], target_sr=48000, ffmpeg=None)
        np.testing.assert_allclose(xf[:, 0], ref, atol=1e-6)

    def test_rebuilt_wav_fmt_extensible_and_unsupported_codecs(self) -> None:
        ref = np.array([0.0, 0.25, -0.5, 0.75], dtype=np.float32)

        def fake_fsb(wav_bytes: bytes, mode: int = 2) -> tuple[object, object]:
            sample = SimpleNamespace(name="test_s", channels=1, frequency=48000, samples=len(ref), data=b"")
            fsb = SimpleNamespace(header=SimpleNamespace(mode=mode), rebuild_sample=lambda _s: wav_bytes)
            return fsb, sample

        # WAVE_FORMAT_EXTENSIBLE with IEEE float subformat
        ext_extra = struct.pack("<HHI", 22, 32, 0) + ac._WAVE_SUBFORMAT_IEEE_FLOAT
        ext_wav = _build_wav(0xFFFE, 1, 48000, 32, ref.astype("<f4").tobytes(), fmt_extra=ext_extra)
        fsb, sample = fake_fsb(ext_wav, mode=5)
        x, _ = ac.decode_sample(fsb, sample, target_sr=48000, ffmpeg=None)
        np.testing.assert_allclose(x[:, 0], ref, atol=1e-6)

        # Unsupported WAV codec (MS ADPCM, format tag 2) -> ValueError
        adpcm_wav = _build_wav(2, 1, 48000, 4, b"\x00" * 32)
        fsb, sample = fake_fsb(adpcm_wav)
        with self.assertRaises(ValueError):
            ac.decode_sample(fsb, sample, target_sr=48000, ffmpeg=None)

        # Unsupported WAV codec (mu-law, format tag 7) -> ValueError
        mulaw_wav = _build_wav(7, 1, 48000, 8, b"\x00" * 16)
        fsb, sample = fake_fsb(mulaw_wav)
        with self.assertRaises(ValueError):
            ac.decode_sample(fsb, sample, target_sr=48000, ffmpeg=None)


# ---------------------------------------------------------------------------
# 3. Low-quality Vorbis (qualities 1..9) and LazyBank SampleError wrapping
# ---------------------------------------------------------------------------

class TestVorbisLowQualityAndSampleError(unittest.TestCase):
    def test_vorbis_setup_qualities_1_to_9_without_ffmpeg(self) -> None:
        from fsb5.vorbis_headers import lookup

        low_entries = [(crc, q, ch, sr) for crc, (q, ch, sr) in lookup.items() if 1 <= q <= 9]
        self.assertGreaterEqual(len(low_entries), 41)
        for crc, q, ch, sr in low_entries:
            ac._VORBIS_SETUPS.pop(crc, None)
            setup, short, long_, modes = ac._vorbis_setup(crc)
            self.assertEqual(zlib.crc32(setup) & 0xFFFFFFFF, crc, f"CRC mismatch for q={q} ch={ch} sr={sr}")
            self.assertGreater(short, 0)
            self.assertGreaterEqual(long_, short)
            self.assertGreater(len(modes), 0)

    def test_vorbis_quality_10_still_works(self) -> None:
        from fsb5.vorbis_headers import lookup

        crc_q10 = next(crc for crc, (q, ch, sr) in lookup.items() if q >= 10)
        ac._VORBIS_SETUPS.pop(crc_q10, None)
        setup, short, long_, modes = ac._vorbis_setup(crc_q10)
        self.assertEqual(zlib.crc32(setup) & 0xFFFFFFFF, crc_q10)
        self.assertGreater(len(modes), 0)

    def test_lazy_bank_wraps_decode_errors_for_ffmpeg_and_builtin(self) -> None:
        pcm16_bytes = b"\x00\x00" * 16
        c0 = _build_fsb5_container([(pcm16_bytes, 16, 1, 9)], mode=2)
        with tempfile.TemporaryDirectory() as td:
            bank_path = Path(td) / "err.bank"
            bank_path.write_bytes(c0)
            for ffmpeg_arg in (None, "/nonexistent/ffmpeg"):
                bank = ac.LazyBank(bank_path, ffmpeg=ffmpeg_arg)
                with mock.patch.object(ac, "decode_sample", side_effect=RuntimeError("boom")):
                    with self.assertRaises(ac.SampleError) as ctx_get:
                        bank.get(0)
                    self.assertEqual(ctx_get.exception.index, 0)

                    with self.assertRaises(ac.SampleError) as ctx_whole:
                        bank.get_whole_loop(0)
                    self.assertEqual(ctx_whole.exception.index, 0)

                with self.assertRaises(KeyError):
                    bank.get_whole_loop(99)


# ---------------------------------------------------------------------------
# 4. EGO BDL sequential parsing, bounds checks, and silent sweep guards
# ---------------------------------------------------------------------------

class TestEgoBdlImporter(unittest.TestCase):
    def test_parse_bdl_ignores_embedded_egoe_in_pcm(self) -> None:
        # Embed b"egoe" directly inside track 0's PCM payload
        pcm0 = np.zeros(128, dtype="<i2")
        egoe_samples = np.frombuffer(b"egoe", dtype="<i2")
        pcm0[10:12] = egoe_samples
        pcm0[50:52] = egoe_samples

        pcm1 = np.full(128, 4000, dtype="<i2")
        pcm2 = np.full(128, -4000, dtype="<i2")
        pcm3 = np.full(128, 2000, dtype="<i2")

        blocks = [
            _build_egoe_block(pcm0, curves=b"egoe_in_curves!!"),
            _build_egoe_block(pcm1),
            _build_egoe_block(pcm2),
            _build_egoe_block(pcm3),
        ]
        bdl = _build_bdl(blocks)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "embedded.bdl"
            p.write_bytes(bdl)
            tracks = ego.parse_bdl(p)
            self.assertEqual(len(tracks), 4)
            self.assertEqual(len(tracks[0].pcm), 128)
            np.testing.assert_allclose(tracks[0].pcm[10:12], egoe_samples.astype(np.float32) / 32768.0)
            np.testing.assert_allclose(tracks[1].pcm[0], 4000.0 / 32768.0)

    def test_parse_bdl_rejects_malformed_inputs(self) -> None:
        valid_pcm = np.full(64, 1000, dtype="<i2")
        valid_block = _build_egoe_block(valid_pcm)

        cases = [
            ("short_bndl", b"bndl\x01"),
            ("bad_magic", b"XXXX\x77\x00\x00\x00"),
            ("too_few_blocks", _build_bdl([valid_block, valid_block, valid_block])),
            ("truncated_egoe_hdr", _build_bdl([b"egoe" + b"\x00" * 20])),
            ("zero_sr", _build_bdl([_build_egoe_block(valid_pcm, sr=0), valid_block, valid_block, valid_block])),
            ("truncated_pcm", _build_bdl([valid_block[:80]])),
            ("truncated_rpm", _build_bdl([valid_block[: 72 + 4 + 64 * 2 + 8]])),
            ("truncated_grains", _build_bdl([valid_block[:-4]])),
            ("one_grain", _build_bdl([_build_egoe_block(valid_pcm, grains=np.array([0.0], dtype="<f8")), valid_block, valid_block, valid_block])),
            ("zero_grains", _build_bdl([_build_egoe_block(valid_pcm, grains=np.array([], dtype="<f8")), valid_block, valid_block, valid_block])),
        ]
        with tempfile.TemporaryDirectory() as td:
            for name, raw in cases:
                with self.subTest(case=name):
                    p = Path(td) / f"{name}.bdl"
                    p.write_bytes(raw)
                    with self.assertRaises(SystemExit):
                        ego.parse_bdl(p)

    def test_main_rejects_silent_sweeps_and_empty_grains(self) -> None:
        silent_pcm = np.zeros(256, dtype="<i2")
        blocks = [_build_egoe_block(silent_pcm) for _ in range(4)]
        bdl = _build_bdl(blocks)

        with tempfile.TemporaryDirectory() as td:
            bdl_path = Path(td) / "silent.bdl"
            out_dir = Path(td) / "out"
            bdl_path.write_bytes(bdl)

            with mock.patch.object(sys, "argv", ["port_ego_bdl.py", str(bdl_path), str(out_dir), "--ffmpeg", "fake-ffmpeg"]):
                with mock.patch.object(ego.subprocess, "run", return_value=SimpleNamespace(returncode=0)):
                    with self.assertRaises(SystemExit) as ctx:
                        ego.main()
                    self.assertIn("silent", str(ctx.exception).lower())

            # Verify empty-rs guard in main() when a track has < 2 grains
            loud_pcm = np.full(256, 0.5, dtype=np.float32)
            bad_tracks = [
                ego.EgoeTrack(i, 119, 48000, loud_pcm, np.array([6000.0], dtype=np.float32), np.array([0.0], dtype=np.float64))
                for i in range(4)
            ]
            with mock.patch.object(sys, "argv", ["port_ego_bdl.py", str(bdl_path), str(out_dir), "--ffmpeg", "fake-ffmpeg"]):
                with mock.patch.object(ego.subprocess, "run", return_value=SimpleNamespace(returncode=0)):
                    with mock.patch.object(ego, "parse_bdl", return_value=bad_tracks):
                        with mock.patch.object(ego, "encode_ogg", return_value=1):
                            with self.assertRaises(SystemExit) as ctx:
                                ego.main()
                            self.assertIn("cycles", str(ctx.exception).lower())

            # Also verify rms on empty array returns 0.0 (not NaN)
            self.assertEqual(ego.rms(np.zeros(0, dtype=np.float32)), 0.0)


if __name__ == "__main__":
    unittest.main()
