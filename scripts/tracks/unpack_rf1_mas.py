"""
An rFactor .mas archive (gMotor 2's MAS2, which packs a venue's meshes and textures) → its files, loose, for
extract_rf1_track.py, which reads a layout folder's loose GMT and texture files.

    python3 -I scripts/tracks/unpack_rf1_mas.py <archive.mas> <out dir>

As read here: a 16-byte scrambled header, the file count at 0x14 and, from 0x1c, one 256-byte record a file: a u32
type, the name (to byte 0xF0 of the record), then u32 offset (from the end of the records), size and packed size. A
file whose packed size is not its size is zlib-compressed. An archive whose records are scrambled as well (some
releases) is refused rather than guessed at.

Daytona's (Daytona.mas: 3,441 files) unpacks to 3,097 GMT meshes and 344 DDS textures, 400 MB.
"""
import os
import re
import struct
import sys
import zlib

RECORDS_AT = 0x1C
RECORD_SIZE = 0x100
NAME_END = 0xF0
SAFE_NAME = re.compile(r'^[A-Za-z0-9_][A-Za-z0-9_ .&()#+\-]*$')
_NON_MAS_MAGICS = (
    b'PK\x03\x04',      # ZIP
    b'\x89PNG',         # PNG
    b'\xff\xd8\xff',    # JPEG
    b'\x1f\x8b',        # gzip
    b'Rar!',            # RAR
    b'7z\xbc\xaf',      # 7z
    b'glTF',            # GLB
    b'DDS ',            # DDS
)


class MasError(ValueError):
    """Raised when a .mas archive is invalid, truncated, scrambled, or fails decompression."""


def _validate_header(b):
    if len(b) < RECORDS_AT:
        raise MasError('too short to be a MAS2 archive')
    hdr = b[:16]
    if hdr == b'\x00' * 16:
        raise MasError('invalid MAS2 header: empty signature')
    if hdr.startswith((b'GMOTORMAS', b'MAS2')):
        return
    for magic in _NON_MAS_MAGICS:
        if hdr.startswith(magic):
            raise MasError(f'invalid MAS2 header signature: {hdr[:8]!r}')
    trimmed = hdr.rstrip(b'\x00')
    if trimmed and all(0x20 <= c <= 0x7E or c in (9, 10, 13) for c in trimmed):
        raise MasError(f'invalid MAS2 header signature: {hdr!r}')


def entries(b):
    """[(name, offset, size, packed size)] with offsets from the start of the archive"""
    _validate_header(b)
    count = struct.unpack_from('<I', b, 0x14)[0]
    data_at = RECORDS_AT + count * RECORD_SIZE
    if data_at > len(b):
        raise MasError(f'{count} files listed: more than the archive holds (records scrambled?)')
    out = []
    for i in range(count):
        r = RECORDS_AT + i * RECORD_SIZE
        name = b[r + 4:r + NAME_END].split(b'\0', 1)[0].decode('latin-1')
        off, size, packed = struct.unpack_from('<3I', b, r + NAME_END)
        if not SAFE_NAME.match(name) or name in ('.', '..'):
            raise MasError(f'record {i}: {name!r} is not a plain file name (records scrambled?)')
        if packed == 0 and size > 0:
            raise MasError(f'{name}: empty packed data for {size}-byte entry')
        if data_at + off > len(b) or data_at + off + packed > len(b):
            raise MasError(f'{name}: runs past the end of the archive')
        out.append((name, data_at + off, size, packed))
    return out


def read_entry(b, name, at, size, packed, archive_name='<mas>'):
    """Decompress (if packed != size) and verify a single MAS entry's bytes."""
    data = b[at:at + packed]
    if packed != size:
        try:
            data = zlib.decompress(data)
        except zlib.error as e:
            raise MasError(f'{archive_name}: {name}: zlib decompression failed ({e})') from e
    if len(data) != size:
        raise MasError(f'{archive_name}: {name}: {len(data)} bytes unpacked, the record says {size}')
    return data


class MasArchive:
    """An rFactor 1 MAS2 archive opened for random-access reads or bulk extraction."""

    def __init__(self, path):
        self.path = path
        self.label = os.path.basename(path)
        with open(path, 'rb') as f:
            self._buf = f.read()
        try:
            self._entries = entries(self._buf)
        except MasError as e:
            raise MasError(f'{self.label}: {e}') from e
        self._by_lower = {name.lower(): (name, at, size, packed) for name, at, size, packed in self._entries}

    def names(self):
        return [name for name, *_ in self._entries]

    def __contains__(self, name):
        return name.lower() in self._by_lower

    def read(self, name):
        rec = self._by_lower.get(name.lower())
        if rec is None:
            raise KeyError(f'{self.label}: entry {name!r} not found')
        orig_name, at, size, packed = rec
        return read_entry(self._buf, orig_name, at, size, packed, self.label)

    def extract_all(self, out_dir):
        os.makedirs(out_dir, exist_ok=True)
        total = 0
        exts = {}
        for name, at, size, packed in self._entries:
            data = read_entry(self._buf, name, at, size, packed, self.label)
            with open(os.path.join(out_dir, name), 'wb') as f:
                f.write(data)
            total += size
            e = os.path.splitext(name)[1].lower()
            exts[e] = exts.get(e, 0) + 1
        return len(self._entries), total, exts


def read_mas_file(archive_path, entry_name):
    """Read a single named file from a .mas archive."""
    return MasArchive(archive_path).read(entry_name)


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__.strip().split('\n\n')[1])
    src, out_dir = sys.argv[1], sys.argv[2]
    try:
        arc = MasArchive(src)
        count, total, exts = arc.extract_all(out_dir)
    except MasError as e:
        raise SystemExit(str(e))
    print(f'{os.path.basename(src)}: {count} files ({", ".join(f"{v} {k}" for k, v in sorted(exts.items()))}), '
          f'{total / 1e6:.0f} MB into {out_dir}')


if __name__ == '__main__':
    main()
