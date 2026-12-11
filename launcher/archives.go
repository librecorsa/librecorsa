package main

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/bodgit/sevenzip"
	"github.com/nwaples/rardecode/v2"
	"golang.org/x/text/encoding/charmap"
)

// Archives a player drops into the import folder: a .zip, .7z or .rar holding a circuit or a car, often in a folder
// with readmes and templates, sometimes in another archive. An archive is read where it is and never unpacked into the
// import folder: its directory is read to recognise what it holds (imports.go), and what is converted is unpacked
// into the launcher's staging folder (jobs.go). Every name is checked before anything is written, links are left out,
// and what is written is counted and bounded, whatever the archive says its files hold.
//
// The formats are read by pure-Go libraries (github.com/bodgit/sevenzip, github.com/nwaples/rardecode), so nothing
// has to be installed and no program is run on what a player downloaded.

type archiveFormat string

const (
	formatZip archiveFormat = "zip"
	format7z  archiveFormat = "7z"
	formatRAR archiveFormat = "rar"
)

// sniffArchive tells an archive by its first bytes, whatever its name says: a 7z or a RAR named .zip is common
func sniffArchive(head []byte) archiveFormat {
	switch {
	case bytes.HasPrefix(head, []byte("PK\x03\x04")), bytes.HasPrefix(head, []byte("PK\x05\x06")):
		return formatZip
	case bytes.HasPrefix(head, []byte("7z\xbc\xaf\x27\x1c")):
		return format7z
	case bytes.HasPrefix(head, []byte("Rar!\x1a\x07")):
		return formatRAR
	}
	return ""
}

// otherArchiveName is an archive the launcher doesn't unpack (by its name: these have no reliable first bytes
// worth sniffing for), told to the player as such rather than as "a file"
var otherArchiveName = regexp.MustCompile(`(?i)\.(tar|gz|tgz|xz|txz|bz2|tbz2?|zst|lzh|arj|cab|iso|dmg)$|\.(7z|zip|rar)\.0*[1-9][0-9]*$|\.r[0-9]{2}$|\.z[0-9]{2}$`)

// archiveName is a name that says archive: a file inside an archive is looked into when it has one (its bytes can't
// be sniffed until it is unpacked)
var archiveName = regexp.MustCompile(`(?i)\.(zip|7z|rar)$`)

// The bounds on what one item unpacks: an Assetto Corsa circuit can be several gigabytes, a car a few hundred
// megabytes. A zip bomb stops at the ratio bound long before the disk fills.
const (
	maxUnpackBytes = 48 << 30
	// maxUnpackRatio bounds what an archive may unpack to, as a multiple of its own size (at least maxUnpackFloor)
	maxUnpackRatio = 200
	maxUnpackFloor = 2 << 30
	// maxNestedArchive bounds an archive inside an archive, which is unpacked to be looked into
	maxNestedArchive = 16 << 30
	// maxRARDictionary bounds the memory a RAR file's decoder may ask for (RAR 7 allows far more than any mod needs)
	maxRARDictionary = 1 << 30
	// maxSolidRARSniffEntries, maxSolidRARSniffBytes and maxSolidRARSniffTotalBytes bound sequential reads when
	// sniffing headers (e.g. Speed Dreams XMLs) inside solid RAR archives so large solid archives never stall scanning.
	maxSolidRARSniffEntries    = 64
	maxSolidRARSniffBytes      = 8 << 20
	maxSolidRARSniffTotalBytes = 16 << 20
)

var (
	errArchiveEncrypted = errors.New("it is password-protected, so the launcher can't unpack it: if you have the password, unpack it yourself into a folder here")
	errArchiveUnsafe    = errors.New("it holds a file named to land outside its folder, so it isn't unpacked")
	errArchiveTooBig    = errors.New("it unpacks to more than the launcher allows for one circuit or car")
)

// archiveMember is one entry of an archive's directory
type archiveMember struct {
	// path is its cleaned name: relative, forward slashes
	path string
	size int64
	dir  bool
	// link is a symbolic or hard link, a junction or a file copy: never unpacked
	link bool
	// skipped is a name no file system takes everywhere (a reserved device name, a `?`): left out
	skipped bool
	// index in the archive's own list
	index int
}

// archive is an open archive, read from a folder through os.Root
type archive struct {
	format  archiveFormat
	size    int64
	entries []archiveMember
	// unsafe is the first entry named to land outside its folder (`..`, an absolute path): the archive isn't unpacked
	unsafe string
	// encrypted: its directory or its files need a password
	encrypted bool

	file *os.File
	zip  *zip.Reader
	sz   *sevenzip.Reader
	rar  []*rardecode.File
	// rarFS and rarName open the RAR file again for a pass through it
	rarFS   fs.FS
	rarName string
	// solidSniffBytes tracks cumulative decompressed bytes scanned during solid RAR header sniffing
	solidSniffBytes int64
}

// openArchive opens name in root as the archive format says, and reads its directory
func openArchive(root *os.Root, name string, format archiveFormat) (*archive, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("%s is not a file", name)
	}
	a := &archive{format: format, size: info.Size(), file: f}
	if err := a.readDirectory(root, name); err != nil {
		f.Close()
		return nil, err
	}
	return a, nil
}

func (a *archive) Close() error { return a.file.Close() }

func (a *archive) readDirectory(root *os.Root, name string) error {
	add := func(raw string, size int64, dir, link bool, index int) {
		p, ok := archivePath(raw)
		switch {
		case !ok:
			if a.unsafe == "" {
				a.unsafe = raw
			}
			return
		case p == "":
			// The archive's own root ("./")
			return
		}
		a.entries = append(a.entries, archiveMember{path: p, size: size, dir: dir, link: link, skipped: !portablePath(p), index: index})
	}
	switch a.format {
	case formatZip:
		zr, err := zip.NewReader(a.file, a.size)
		if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
			return damaged(err)
		}
		a.zip = zr
		for i, zf := range zr.File {
			raw := zf.Name
			if zf.NonUTF8 || !utf8.ValidString(raw) {
				// A zip tool that doesn't mark its names UTF-8 writes them in the DOS code page the format began with
				raw, _ = charmap.CodePage437.NewDecoder().String(raw)
			}
			if zf.Flags&1 != 0 {
				a.encrypted = true
			}
			mode := zf.Mode()
			add(raw, int64(zf.UncompressedSize64), mode.IsDir() || strings.HasSuffix(raw, "/"), mode&fs.ModeSymlink != 0, i)
		}
	case format7z:
		r, err := sevenzip.NewReader(a.file, a.size)
		if err != nil {
			if isEncryptedError(err) {
				a.encrypted = true
				return nil
			}
			return damaged(err)
		}
		a.sz = r
		probed := false
		for i, f := range r.File {
			mode := f.FileInfo().Mode()
			// A Windows reparse point (a link or a junction)
			link := mode&fs.ModeSymlink != 0 || f.Attributes&0x400 != 0
			add(f.Name, int64(f.UncompressedSize), mode.IsDir(), link, i)
			// Whether its files need a password shows only once one is read: the first byte of the first one
			if !probed && !mode.IsDir() && f.UncompressedSize > 0 {
				probed = true
				if rc, err := f.Open(); err != nil {
					a.encrypted = isEncryptedError(err)
				} else {
					_, err := rc.Read(make([]byte, 1))
					a.encrypted = isEncryptedError(err)
					rc.Close()
				}
			}
		}
	case formatRAR:
		a.rarFS, a.rarName = root.FS(), name
		files, err := rardecode.List(name, rardecode.FileSystem(a.rarFS), rardecode.MaxDictionarySize(maxRARDictionary))
		if err != nil {
			if errors.Is(err, rardecode.ErrArchiveEncrypted) || errors.Is(err, rardecode.ErrArchivedFileEncrypted) {
				a.encrypted = true
				return nil
			}
			return damaged(err)
		}
		a.rar = files
		for i, f := range files {
			if f.Encrypted || f.HeaderEncrypted {
				a.encrypted = true
			}
			size := f.UnPackedSize
			if f.UnKnownSize {
				size = -1
			}
			add(f.Name, size, f.IsDir, f.LinkType != 0 || f.Mode()&fs.ModeSymlink != 0, i)
		}
	default:
		return fmt.Errorf("not an archive the launcher reads")
	}
	return nil
}

// isEncryptedError reports whether a 7z read failed for want of a password
func isEncryptedError(err error) bool {
	var re sevenzip.ReadError
	return errors.As(err, &re) && re.Encrypted
}

// damaged words a library's failure to read an archive for the player
func damaged(err error) error {
	msg := err.Error()
	for _, prefix := range []string{"zip: ", "sevenzip: ", "rardecode: "} {
		msg = strings.TrimPrefix(msg, prefix)
	}
	switch {
	case errors.Is(err, rardecode.ErrMultiVolume), strings.Contains(msg, "volume"):
		return errors.New("it is one part of an archive split into several files: unpack the parts yourself into a folder here (7-Zip or WinRAR can)")
	case errors.Is(err, zip.ErrFormat), errors.Is(err, zip.ErrAlgorithm):
		return fmt.Errorf("it can't be read (%s): it may be damaged or cut short, or use a compression the launcher doesn't read; unpack it yourself into a folder here", msg)
	}
	return fmt.Errorf("it can't be read (%s): it may be damaged or cut short; unpack it yourself into a folder here", msg)
}

// archivePath cleans an entry's name into a relative path with forward slashes ("" for the archive's own root); false
// when it would land outside the folder it is unpacked into: absolute, on a drive, or through `..`
func archivePath(name string) (string, bool) {
	p := strings.ReplaceAll(name, `\`, "/")
	if strings.HasPrefix(p, "/") || (len(p) >= 2 && p[1] == ':') || strings.ContainsRune(p, 0) {
		return "", false
	}
	var segs []string
	for seg := range strings.SplitSeq(p, "/") {
		switch seg {
		case "", ".":
			continue
		case "..":
			return "", false
		}
		segs = append(segs, seg)
	}
	out := strings.Join(segs, "/")
	return out, len(out) <= 1024
}

// reservedName is a Windows device name, which Windows keeps whatever extension follows it
var reservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$`)

// portablePath reports whether every segment of a cleaned path is a name every system can create: no character
// Windows refuses, no trailing dot or space (which Windows drops, so two names would meet), no device name
func portablePath(p string) bool {
	for seg := range strings.SplitSeq(p, "/") {
		if len(seg) > 255 || !utf8.ValidString(seg) || strings.ContainsAny(seg, `:*?"<>|`) || strings.ContainsFunc(seg, unicode.IsControl) {
			return false
		}
		if strings.HasSuffix(seg, ".") || strings.HasSuffix(seg, " ") {
			return false
		}
		stem, _, _ := strings.Cut(seg, ".")
		if reservedName.MatchString(strings.TrimSpace(stem)) {
			return false
		}
	}
	return true
}

// readHead reads up to n bytes of a file entry (nil when it can't be read cheaply: a link, or a solid RAR entry past
// the sequential sniff budget)
func (a *archive) readHead(e archiveMember, n int64) []byte {
	if e.dir || e.link || e.skipped || a.encrypted {
		return nil
	}
	var rc io.ReadCloser
	var err error
	switch a.format {
	case formatZip:
		rc, err = a.zip.File[e.index].Open()
	case format7z:
		rc, err = a.sz.File[e.index].Open()
	case formatRAR:
		rc, err = a.rar[e.index].Open()
		if err != nil {
			return a.readHeadSolidRAR(e, n)
		}
	}
	if err != nil {
		return nil
	}
	defer rc.Close()
	b, _ := io.ReadAll(io.LimitReader(rc, n))
	return b
}

// readHeadSolidRAR performs a bounded sequential read to fetch up to n bytes of a file inside a solid RAR archive.
func (a *archive) readHeadSolidRAR(e archiveMember, n int64) []byte {
	if e.index < 0 || e.index >= len(a.rar) || e.index >= maxSolidRARSniffEntries {
		return nil
	}
	var priorBytes int64
	for i := 0; i < e.index; i++ {
		f := a.rar[i]
		if f.IsDir {
			continue
		}
		if f.UnKnownSize || f.UnPackedSize < 0 {
			return nil
		}
		priorBytes += f.UnPackedSize
		if priorBytes > maxSolidRARSniffBytes || a.solidSniffBytes+priorBytes > maxSolidRARSniffTotalBytes {
			return nil
		}
	}
	rr, err := rardecode.OpenReader(a.rarName, rardecode.FileSystem(a.rarFS), rardecode.MaxDictionarySize(maxRARDictionary))
	if err != nil {
		return nil
	}
	defer rr.Close()
	var scanned int64
	for i := 0; i <= e.index; i++ {
		hdr, err := rr.Next()
		if err != nil {
			return nil
		}
		if i == e.index {
			b, _ := io.ReadAll(io.LimitReader(rr, n))
			a.solidSniffBytes += scanned + int64(len(b))
			return b
		}
		if !hdr.IsDir {
			if hdr.UnKnownSize || hdr.UnPackedSize < 0 {
				return nil
			}
			scanned += hdr.UnPackedSize
			if scanned > maxSolidRARSniffBytes || a.solidSniffBytes+scanned > maxSolidRARSniffTotalBytes {
				return nil
			}
		}
	}
	return nil
}

// unpackLimit is what the archive may unpack to in all
func (a *archive) unpackLimit() int64 {
	return min(maxUnpackBytes, max(maxUnpackFloor, a.size*maxUnpackRatio))
}

// unpack writes the entries want picks into dest, each at the path want gives, in the archive's order (a solid
// archive is read once, front to back). Links and names no system takes everywhere are left out, and told to skip.
// Nothing is written past limit bytes in all.
func (a *archive) unpack(ctx context.Context, dest *os.Root, want func(e archiveMember) (string, bool), w *unpackWriter) error {
	if a.encrypted {
		return errArchiveEncrypted
	}
	if a.unsafe != "" {
		return fmt.Errorf("%w (%s)", errArchiveUnsafe, a.unsafe)
	}
	picked := map[int]string{}
	for _, e := range a.entries {
		to, ok := want(e)
		if !ok || e.dir {
			continue
		}
		if e.link {
			w.skip(fmt.Sprintf("a link (%s): links are never unpacked", e.path))
			continue
		}
		if e.skipped {
			w.skip(fmt.Sprintf("%s: a name this computer can't use", e.path))
			continue
		}
		picked[e.index] = to
	}
	if len(picked) == 0 {
		return nil
	}
	one := func(index int, r io.Reader) error {
		to := picked[index]
		delete(picked, index)
		if err := w.file(ctx, dest, to, r); err != nil {
			if errors.Is(err, errArchiveTooBig) || ctx.Err() != nil || errors.Is(err, errUnpackWrite) {
				return err
			}
			if isEncryptedError(err) {
				return errArchiveEncrypted
			}
			return damaged(fmt.Errorf("%s: %w", to, err))
		}
		return nil
	}
	switch a.format {
	case formatZip:
		for i, zf := range a.zip.File {
			if _, ok := picked[i]; !ok {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				return damaged(err)
			}
			err = one(i, rc)
			rc.Close()
			if err != nil {
				return err
			}
		}
	case format7z:
		// In order, each closed before the next is opened: the library then reads a solid stream once
		for i, f := range a.sz.File {
			if _, ok := picked[i]; !ok {
				continue
			}
			rc, err := f.Open()
			if err != nil {
				if isEncryptedError(err) {
					return errArchiveEncrypted
				}
				return damaged(err)
			}
			err = one(i, rc)
			rc.Close()
			if err != nil {
				return err
			}
		}
	case formatRAR:
		rr, err := rardecode.OpenReader(a.rarName, rardecode.FileSystem(a.rarFS), rardecode.MaxDictionarySize(maxRARDictionary))
		if err != nil {
			return damaged(err)
		}
		defer rr.Close()
		// Next numbers the files as List did
		for i := 0; len(picked) > 0; i++ {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if _, err := rr.Next(); err != nil {
				if err == io.EOF {
					break
				}
				if errors.Is(err, rardecode.ErrArchiveEncrypted) || errors.Is(err, rardecode.ErrArchivedFileEncrypted) {
					return errArchiveEncrypted
				}
				return damaged(err)
			}
			if _, ok := picked[i]; !ok {
				continue
			}
			if err := one(i, rr); err != nil {
				return err
			}
		}
	}
	if len(picked) > 0 {
		return damaged(errors.New("some of its files weren't found where its directory says"))
	}
	return nil
}

// errUnpackWrite is a file that couldn't be written (the disk is full, a name met another): not the archive's fault
var errUnpackWrite = errors.New("couldn't be written")

// unpackWriter writes what archives unpack into the staging folder, counting it against one bound for everything an
// item unpacks (its archive and any inside it), and reports progress
type unpackWriter struct {
	limit    int64
	written  int64
	files    int
	progress func(written int64)
	skip     func(what string)
	buf      []byte
	seen     map[string]string
}

func newUnpackWriter(limit int64, progress func(int64), skip func(string)) *unpackWriter {
	if progress == nil {
		progress = func(int64) {}
	}
	if skip == nil {
		skip = func(string) {}
	}
	return &unpackWriter{limit: limit, progress: progress, skip: skip, buf: make([]byte, 1<<20), seen: map[string]string{}}
}

// file writes r into dest at rel, using deterministic first-entry resolution when an archive contains duplicate or
// case-colliding paths (leaving out subsequent duplicates with a warning rather than aborting).
func (w *unpackWriter) file(ctx context.Context, dest *os.Root, rel string, r io.Reader) error {
	lower := strings.ToLower(rel)
	if w.seen != nil {
		if prev, dup := w.seen[lower]; dup {
			if prev == rel {
				w.skip(fmt.Sprintf("a duplicate entry (%s)", rel))
			} else {
				w.skip(fmt.Sprintf("a duplicate entry (%s, same name as %s)", rel, prev))
			}
			return nil
		}
	}
	w.files++
	if w.files > maxImportEntries {
		return fmt.Errorf("%w: more than %d files", errArchiveTooBig, maxImportEntries)
	}
	if dir := path.Dir(rel); dir != "." {
		if err := dest.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("%s: %w (%v)", rel, errUnpackWrite, err)
		}
	}
	out, err := dest.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			if w.seen != nil {
				w.seen[lower] = rel
			}
			w.skip(fmt.Sprintf("a duplicate entry (%s)", rel))
			return nil
		}
		return fmt.Errorf("%s: %w (%v)", rel, errUnpackWrite, err)
	}
	if w.seen != nil {
		w.seen[lower] = rel
	}
	left := w.limit - w.written
	src := &ctxReader{ctx: ctx, r: io.LimitReader(r, left+1)}
	n, err := io.CopyBuffer(&countWriter{w: out, add: func(n int64) {
		w.written += n
		w.progress(w.written)
	}}, src, w.buf)
	if cerr := out.Close(); err == nil && cerr != nil {
		err = fmt.Errorf("%s: %w (%v)", rel, errUnpackWrite, cerr)
	}
	if err != nil {
		var werr *writeError
		if errors.As(err, &werr) {
			return fmt.Errorf("%s: %w (%v)", rel, errUnpackWrite, werr.err)
		}
		return err
	}
	if n > left {
		return errArchiveTooBig
	}
	return nil
}

// ctxReader stops a read when ctx ends
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c *ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// countWriter counts what it writes, and tells a write's failure (the disk) from a read's (the archive)
type countWriter struct {
	w   io.Writer
	add func(int64)
}

type writeError struct{ err error }

func (e *writeError) Error() string { return e.err.Error() }

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.add(int64(n))
	if err != nil {
		return n, &writeError{err}
	}
	return n, nil
}
