package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"
)

// What is converted is a copy: the item (a circuit's or a car's folder) copied or unpacked from the import folder into
// a private folder of the launcher's own. A car is put there as Assetto Corsa lays cars out, with what its author left
// outside its own folder and the converter reads:
//
//	<private folder>/
//	  content/cars/<car>/          the car itself (any other item: <private folder>/<item>/)
//	  content/cars/<other car>/    a car it shares its model or its sound with, as the converter names it (`needs`)
//	  extension/config, textures   the extension's files from the top of the archive the car came in
//	  tmp/                         the converter's own temporary files, so nothing of a stopped one is left behind

// carsDir is where a car goes in the private folder
const carsDir = "content/cars"

const (
	// maxNeighbours bounds the other cars brought along for one car
	maxNeighbours = 3
	// maxExtensionBytes bounds the extension's files brought along for a car: a mod's own are a few megabytes, and a
	// whole game folder's, which most of a car's config never names, can be gigabytes
	maxExtensionBytes = 512 << 20
)

// stagedItem is an item's copy
type stagedItem struct {
	// path is the item's folder; dir the private folder it is in
	path, dir string
	name      string
}

// cleanup removes the copy, and what the converter left in its temporary folder. What can't be removed yet (a file
// another program holds) goes before the next conversion (newStaging).
func (st *stagedItem) cleanup() { os.RemoveAll(st.dir) }

// env is an environment whose temporary folder is the copy's own
func (st *stagedItem) env(env []string) []string {
	tmp := filepath.Join(st.dir, "tmp")
	if os.MkdirAll(tmp, 0o700) != nil {
		return env
	}
	return append(slices.Clone(env), "TEMP="+tmp, "TMP="+tmp, "TMPDIR="+tmp)
}

// words puts a line of the converter's in the player's words: the copy's path, which means nothing to them, becomes
// the item's name
func (st *stagedItem) words(line string) string {
	for _, p := range []string{st.path, filepath.ToSlash(st.path)} {
		line = strings.ReplaceAll(line, p, st.name)
	}
	return line
}

var errDiskFull = errors.New("the disk the launcher keeps its files on is full: free some space, then convert it again (a circuit can take several gigabytes while it is converted)")

// isDiskFull reports whether err is a write that found no room
func isDiskFull(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	if runtime.GOOS == "windows" {
		// ERROR_HANDLE_DISK_FULL, ERROR_DISK_FULL
		return errno == 39 || errno == 112
	}
	return errno == syscall.ENOSPC
}

// stagingDir holds the copies of what is converted, in the toolchain's folder (this user's alone, and on a disk with
// room: a circuit can be gigabytes, more than a temporary folder held in memory may take)
func (js *jobs) stagingDir() string { return filepath.Join(js.tc.dir, "staging") }

// newStaging makes a new private folder in the staging folder. What an earlier launcher left there (one that stopped
// mid-copy) goes first, as far as it can: a leftover another program still holds open is left for the next time
// rather than stopping this conversion.
func (js *jobs) newStaging() (string, error) {
	if err := js.tc.makeDir(); err != nil {
		return "", err
	}
	base := js.stagingDir()
	os.RemoveAll(base)
	if err := os.Mkdir(base, 0o700); err != nil {
		info, serr := os.Lstat(base)
		if serr != nil || !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 {
			return "", err
		}
	}
	// MkdirTemp makes it 0700
	return os.MkdirTemp(base, "i*")
}

// stageItem copies or unpacks one item of the import folder's entry name into a new private folder. The text files met
// on the way down to it (a readme beside the car's folder, in the archive it came in) are copied into it, so the
// converter reads what its author wrote about it. It is recognised again in the copy, which is what is converted.
func (js *jobs) stageItem(ctx context.Context, j *job, name string, it importItem) (*stagedItem, error) {
	dir, err := js.newStaging()
	if err != nil {
		return nil, err
	}
	folder := it.Name
	if !validImportName(folder) || !portablePath(folder) {
		folder = "item"
	}
	rel := folder
	if it.Kind == kindACCar {
		rel = carsDir + "/" + folder
	}
	staged := &stagedItem{path: filepath.Join(dir, filepath.FromSlash(rel)), dir: dir, name: it.Name}
	fail := func(err error) (*stagedItem, error) {
		staged.cleanup()
		return nil, err
	}
	dest, err := os.OpenRoot(dir)
	if err != nil {
		return fail(err)
	}
	defer dest.Close()
	st := js.newStager(ctx, j, dest, rel)
	if err := st.pull(js.importDir, name, it.Path); err != nil {
		return fail(err)
	}
	st.writeTexts()
	if it.Kind == kindACCar {
		js.stageAround(ctx, j, dest, staged, name, it)
		if ctx.Err() != nil {
			return fail(ctx.Err())
		}
	}
	if kind, file := detectFolder(rootTree{dest}, rel); kind != it.Kind || file != it.file {
		if it.InArchive {
			return fail(fmt.Errorf("%s wasn't recognised once unpacked (as %s): it may be damaged", it.Name, kind))
		}
		return fail(fmt.Errorf("%s %w", it.Name, errChangedWhileCopied))
	}
	return staged, nil
}

// needsLine is a car folder the converter wants beside the one it converts (`mod-tool needs <kind> <folder>`)
var needsLine = regexp.MustCompile(`^needs:\s*(.+)$`)

// stageAround brings what a car leaves outside its own folder: the cars it shares its model or sound with, and the
// extension's files from the top of its archive. None of it is required: what can't be had is told in the log, and
// the converter says what it means for the car.
func (js *jobs) stageAround(ctx context.Context, j *job, dest *os.Root, staged *stagedItem, name string, it importItem) {
	modTool := filepath.Join(js.conv.Dir, filepath.FromSlash(js.conv.ModTool))
	out := newRingLog(50)
	if err := js.run(ctx, out, staged.env(js.programEnv()), js.tc.nodePath(), modTool, "needs", it.Kind, staged.path); err != nil && ctx.Err() == nil {
		j.log.add(fmt.Sprintf("couldn't ask what %s needs beside it: %v", it.Name, err))
	}
	lines, _ := out.tail(out.max)
	var wanted []string
	for _, l := range lines {
		if m := needsLine.FindStringSubmatch(strings.TrimSpace(l)); m != nil && len(wanted) < maxNeighbours {
			if n := strings.TrimSpace(m[1]); validImportName(n) && portablePath(n) && !strings.EqualFold(n, path.Base(filepath.ToSlash(staged.path))) {
				wanted = append(wanted, n)
			}
		}
	}
	for _, n := range wanted {
		if ctx.Err() != nil {
			return
		}
		switch err := js.stageNeighbour(ctx, j, dest, name, it, n); {
		case err == nil:
			j.log.add(fmt.Sprintf("brought the car %s along: %s uses its files", n, it.Name))
		case ctx.Err() == nil:
			j.log.add(fmt.Sprintf("%s uses files of the car %s, which couldn't be brought along: %v", it.Name, n, err))
		}
	}
	// The extension's files, for a car in content/cars/ of a tree that has an extension/ beside its content/
	segs := strings.Split(it.Path, "/")
	if len(segs) < 3 || !strings.EqualFold(segs[len(segs)-2], "cars") || !strings.EqualFold(segs[len(segs)-3], "content") {
		return
	}
	for _, sub := range []string{"config", "textures"} {
		if ctx.Err() != nil {
			return
		}
		to := "extension/" + sub
		st := js.newStager(ctx, j, dest, to)
		st.w.limit = maxExtensionBytes
		st.quiet = true
		if err := st.pull(js.importDir, name, strings.Join(append(slices.Clone(segs[:len(segs)-3]), "extension", sub), "/")); err != nil {
			dest.RemoveAll(to)
			if !errors.Is(err, errNoItem) && ctx.Err() == nil {
				j.log.add(fmt.Sprintf("left the extension's %s out: %v", sub, err))
			}
		}
	}
}

// stageNeighbour brings the car folder n along with the car it: from beside it (in its folder or its archive), else
// from wherever in the import folder a car of that name is
func (js *jobs) stageNeighbour(ctx context.Context, j *job, dest *os.Root, name string, it importItem, n string) error {
	to := carsDir + "/" + n
	pull := func(entry, itemPath string) error {
		st := js.newStager(ctx, j, dest, to)
		st.quiet = true
		err := st.pull(js.importDir, entry, itemPath)
		if err != nil {
			dest.RemoveAll(to)
		}
		return err
	}
	if it.Path != "" {
		beside := n
		if i := strings.LastIndexByte(it.Path, '/'); i >= 0 {
			beside = it.Path[:i+1] + n
		}
		if err := pull(name, beside); !errors.Is(err, errNoItem) {
			return err
		}
	}
	root, err := os.OpenRoot(js.importDir)
	if err != nil {
		return err
	}
	entries, err := listImports(root, js.conv.Importers, js.scanner, time.Now().Add(convertWait))
	root.Close()
	if err != nil {
		return err
	}
	for _, e := range entries {
		for _, x := range e.Items {
			if x.Kind == kindACCar && strings.EqualFold(x.Name, n) {
				return pull(e.Name, x.Path)
			}
		}
	}
	return errors.New("it isn't in the import folder")
}

// stager copies or unpacks one folder (an item, or something beside it) into the staging folder
type stager struct {
	ctx  context.Context
	dest *os.Root
	// folder is where it goes in the staging folder
	folder string
	w      *unpackWriter
	// total starts a copy or an unpacking of n bytes, for the progress bar; base is what was written before it
	total func(n int64)
	base  int64
	// quiet: what is left out goes to the log only, not among the job's warnings
	quiet bool
	// texts are the readmes met on the way down, written into the item's folder at the end
	texts  []stagedText
	nested int
}

func (js *jobs) newStager(ctx context.Context, j *job, dest *os.Root, folder string) *stager {
	st := &stager{ctx: ctx, dest: dest, folder: folder}
	st.w = newUnpackWriter(maxUnpackBytes, func(n int64) {
		js.update(j, func(s *jobStatus) { s.Done = n - st.base })
	}, func(what string) {
		j.log.add("warning: left out " + what)
		if st.quiet {
			return
		}
		js.update(j, func(s *jobStatus) {
			if w := "Left out " + what; !slices.Contains(s.Warnings, w) && len(s.Warnings) < maxWarnings {
				s.Warnings = append(s.Warnings, w)
			}
		})
	})
	st.total = func(n int64) {
		st.base = st.w.written
		js.update(j, func(s *jobStatus) { s.Done, s.Total = 0, n })
	}
	return st
}

// pull copies or unpacks what is at itemPath in the import folder's entry name into the stager's folder; errNoItem
// when nothing is there
func (st *stager) pull(importDir, name, itemPath string) error {
	src, err := os.OpenRoot(importDir)
	if err != nil {
		return err
	}
	defer src.Close()
	var segs []string
	if itemPath != "" {
		segs = strings.Split(itemPath, "/")
	}
	info, err := src.Lstat(name)
	switch {
	case err != nil:
		return errNoItem
	case info.Mode()&fs.ModeSymlink != 0:
		return fmt.Errorf("%s %w", name, errLinkInImport)
	case info.IsDir():
		sub, err := src.OpenRoot(name)
		if err != nil {
			return err
		}
		defer sub.Close()
		return st.fromDir(sub, segs)
	case info.Mode().IsRegular():
		format := sniffArchive(readHead(src, name, 8))
		if format == "" {
			return errNoItem
		}
		a, err := openArchive(src, name, format)
		if err != nil {
			return err
		}
		defer a.Close()
		st.w.limit = min(st.w.limit, a.unpackLimit())
		return st.fromArchive(a, segs)
	}
	return errNoItem
}

type stagedText struct {
	name string
	data []byte
}

// The text files carried into an item's folder from the folders around it: readmes and licences, small
var (
	textFile = regexp.MustCompile(`(?i)\.(txt|md|rtf|nfo)$`)
)

const (
	maxTexts     = 8
	maxTextBytes = 256 << 10
)

func (st *stager) addText(name string, data []byte) {
	if len(st.texts) < maxTexts && len(data) > 0 && len(data) <= maxTextBytes && portablePath(name) {
		st.texts = append(st.texts, stagedText{name, data})
	}
}

// writeTexts writes the texts met on the way into the item's folder, each unless it has a file of that name
func (st *stager) writeTexts() {
	for _, t := range st.texts {
		f, err := st.dest.OpenFile(st.folder+"/"+t.name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			continue
		}
		f.Write(t.data)
		f.Close()
	}
}

// foldSegs is segs as the folders of t spell them: a name given in another case (`Content/Cars`, a car named in lower
// case by the car that needs it) is the one there
func foldSegs(t importTree, segs []string) []string {
	out := slices.Clone(segs)
	for i, s := range out {
		entries := t.list(strings.Join(out[:i], "/"))
		if slices.ContainsFunc(entries, func(e treeEntry) bool { return e.name == s }) {
			continue
		}
		k := slices.IndexFunc(entries, func(e treeEntry) bool { return strings.EqualFold(e.name, s) })
		if k < 0 {
			return out
		}
		out[i] = entries[k].name
	}
	return out
}

// fromDir walks down segs from a folder of the import folder: through folders, and into an archive when one is on
// the way; the folder segs ends at is copied
func (st *stager) fromDir(sub *os.Root, segs []string) error {
	segs = foldSegs(rootTree{sub}, segs)
	for i := range segs {
		dir := strings.Join(segs[:i], "/")
		st.dirTexts(sub, dir)
		p := strings.Join(segs[:i+1], "/")
		info, err := sub.Lstat(p)
		switch {
		case err != nil:
			return errNoItem
		case info.Mode()&fs.ModeSymlink != 0:
			return fmt.Errorf("%s %w", p, errLinkInImport)
		case info.IsDir():
			continue
		case info.Mode().IsRegular():
			format := sniffArchive(readHead(sub, p, 8))
			if format == "" {
				return errNoItem
			}
			a, err := openArchive(sub, p, format)
			if err != nil {
				return err
			}
			defer a.Close()
			st.w.limit = min(st.w.limit, a.unpackLimit())
			return st.fromArchive(a, segs[i+1:])
		default:
			return errNoItem
		}
	}
	from := strings.Join(segs, "/")
	if from == "" {
		from = "."
	}
	st.total(treeSize(sub, from))
	return copyTreeInto(st.ctx, sub, from, st.dest, st.folder, st.w)
}

// dirTexts notes the text files of a folder on the way down
func (st *stager) dirTexts(sub *os.Root, dir string) {
	for _, e := range (rootTree{sub}).list(dir) {
		if e.regular && textFile.MatchString(e.name) {
			st.addText(e.name, readHead(sub, joinItemPath(dir, e.name), maxTextBytes+1))
		}
	}
}

// fromArchive walks down segs in an archive: through its folders, and into an archive inside it when one is on the
// way (unpacked beside the item's folder, read, then removed); what is under the folder segs ends at is unpacked
func (st *stager) fromArchive(a *archive, segs []string) error {
	if a.encrypted {
		return errArchiveEncrypted
	}
	if a.unsafe != "" {
		return fmt.Errorf("%w (%s)", errArchiveUnsafe, a.unsafe)
	}
	tree := newArchiveTree(a)
	segs = foldSegs(tree, segs)
	for i := range segs {
		dir := strings.Join(segs[:i], "/")
		for _, e := range tree.list(dir) {
			if p := joinItemPath(dir, e.name); e.regular && textFile.MatchString(e.name) && tree.files[p].size <= maxTextBytes {
				st.addText(e.name, tree.head(p, maxTextBytes+1))
			}
		}
		p := strings.Join(segs[:i+1], "/")
		if tree.dirs[p] {
			continue
		}
		e, ok := tree.files[p]
		if !ok {
			return errNoItem
		}
		if i+1 == len(segs) && !archiveName.MatchString(p) {
			// A file that is no archive, where a folder was looked for
			return errNoItem
		}
		if e.size > maxNestedArchive {
			return errArchiveTooBig
		}
		st.nested++
		tmp := fmt.Sprintf(".archive-%d", st.nested)
		rel := tmp + "/" + path.Base(p)
		defer st.dest.RemoveAll(tmp)
		st.total(e.size)
		if err := a.unpack(st.ctx, st.dest, func(x archiveMember) (string, bool) { return rel, x.index == e.index }, st.w); err != nil {
			return err
		}
		format := sniffArchive(readHead(st.dest, rel, 8))
		if format == "" {
			return fmt.Errorf("%s isn't an archive the launcher reads", path.Base(p))
		}
		inner, err := openArchive(st.dest, rel, format)
		if err != nil {
			return err
		}
		defer inner.Close()
		return st.fromArchive(inner, segs[i+1:])
	}
	prefix := strings.Join(segs, "/")
	under := func(p string) (string, bool) {
		if prefix == "" {
			return p, true
		}
		rest, ok := strings.CutPrefix(p, prefix+"/")
		return rest, ok
	}
	var total int64
	for _, e := range a.entries {
		if _, ok := under(e.path); ok && !e.dir && e.size > 0 {
			total += e.size
		}
	}
	st.total(total)
	if err := st.dest.MkdirAll(st.folder, 0o700); err != nil {
		return err
	}
	return a.unpack(st.ctx, st.dest, func(e archiveMember) (string, bool) {
		rest, ok := under(e.path)
		if !ok {
			return "", false
		}
		return st.folder + "/" + rest, true
	}, st.w)
}

// settleSwaps clears what a converter that was ended while it put a circuit or a car in its package left in the mods
// folder (scripts/mods/lib/package-swap.ts): the half-copied new folder (`.<package>.<item>.new`) goes, and the
// installed one it had put aside (`….old`) comes back when nothing has taken its place
func settleSwaps(modsDir string) { settle(modsDir, true) }

// restoreSwaps is settleSwaps for the launcher's start, so what was installed is in the game's list again even when
// nothing is converted: it only brings back, as an import run in a terminal may be at work in the same folder
func restoreSwaps(modsDir string) { settle(modsDir, false) }

func settle(modsDir string, clear bool) {
	entries, _ := os.ReadDir(modsDir)
	for _, e := range entries {
		name := e.Name()
		if !e.IsDir() || !strings.HasPrefix(name, ".") {
			continue
		}
		at := filepath.Join(modsDir, name)
		swap, isOld := strings.CutSuffix(name[1:], ".old")
		if !isOld {
			var isNew bool
			if swap, isNew = strings.CutSuffix(name[1:], ".new"); !isNew {
				continue
			}
		}
		// <package>.<item>: a package's id holds dots, an item's none
		dot := strings.LastIndex(swap, ".")
		if dot <= 0 || !packageIDPattern.MatchString(swap[:dot]) {
			continue
		}
		if !isOld {
			if clear {
				_ = os.RemoveAll(at)
			}
			continue
		}
		pkg, item := filepath.Join(modsDir, swap[:dot]), swap[dot+1:]
		place := filepath.Join(pkg, "cars", item)
		if _, err := os.Lstat(filepath.Join(at, "track_data.json")); err == nil {
			place = filepath.Join(pkg, item)
		}
		if _, err := os.Lstat(place); err == nil {
			if clear {
				_ = os.RemoveAll(at)
			}
		} else if _, err := os.Lstat(pkg); err == nil && os.MkdirAll(filepath.Dir(place), 0o755) == nil {
			_ = whileHeld(func() error { return os.Rename(at, place) })
		}
	}
}
