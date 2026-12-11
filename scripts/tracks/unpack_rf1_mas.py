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


def entries(b):
    """[(name, offset, size, packed size)] with offsets from the start of the archive"""
    if len(b) < RECORDS_AT:
        raise SystemExit('too short to be an archive')
    count = struct.unpack_from('<I', b, 0x14)[0]
    data_at = RECORDS_AT + count * RECORD_SIZE
    if data_at > len(b):
        raise SystemExit(f'{count} files listed: more than the archive holds (records scrambled?)')
    out = []
    for i in range(count):
        r = RECORDS_AT + i * RECORD_SIZE
        name = b[r + 4:r + NAME_END].split(b'\0', 1)[0].decode('latin-1')
        off, size, packed = struct.unpack_from('<3I', b, r + NAME_END)
        if not SAFE_NAME.match(name) or name in ('.', '..'):
            raise SystemExit(f'record {i}: {name!r} is not a plain file name (records scrambled?)')
        if data_at + off + packed > len(b):
            raise SystemExit(f'{name}: runs past the end of the archive')
        out.append((name, data_at + off, size, packed))
    return out


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__.strip().split('\n\n')[1])
    src, out_dir = sys.argv[1], sys.argv[2]
    with open(src, 'rb') as f:
        b = f.read()
    files = entries(b)
    os.makedirs(out_dir, exist_ok=True)
    total = 0
    for name, at, size, packed in files:
        data = b[at:at + packed]
        if packed != size:
            data = zlib.decompress(data)
        if len(data) != size:
            raise SystemExit(f'{name}: {len(data)} bytes unpacked, the record says {size}')
        with open(os.path.join(out_dir, name), 'wb') as f:
            f.write(data)
        total += size
    exts = {}
    for name, *_ in files:
        e = os.path.splitext(name)[1].lower()
        exts[e] = exts.get(e, 0) + 1
    print(f'{os.path.basename(src)}: {len(files)} files ({", ".join(f"{v} {k}" for k, v in sorted(exts.items()))}), '
          f'{total / 1e6:.0f} MB into {out_dir}')


if __name__ == '__main__':
    main()
