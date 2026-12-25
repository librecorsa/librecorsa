# Test archives from libarchive

These three RAR files are test files of libarchive (https://www.libarchive.org), version 3.8.11
(`libarchive/test/*.rar.uu`, decoded from uuencoding, names unchanged). They were copied from the
`tests/fixtures/libarchive/` folder of the rar-reader crate, version 0.1.0, which distributes them
unchanged under libarchive's license.

| File | What `tests/archive_security.rs` uses it for |
| --- | --- |
| `test_read_format_rar_compress_normal.rar` | A real RAR 4 archive, LZSS-compressed |
| `test_read_format_rar4_encrypted.rar` | A RAR 4 archive with encrypted files |
| `test_rar_multivolume_single_file.part1.rar` | The first part of a RAR 4 archive split into three |

They are copyright the libarchive contributors who made them, and distributed under libarchive's
2-clause BSD license:

```
Copyright (c) 2003-2007 Tim Kientzle
Copyright (c) 2011 Andres Mejia
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE AUTHOR(S) ``AS IS'' AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
IN NO EVENT SHALL THE AUTHOR(S) BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

They are used only by the tests and are not part of any build of the launcher.
