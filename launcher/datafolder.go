package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// The data folder: where the launcher keeps what grows as the player plays. The browser profile the game runs in
// (the saves, the settings and the circuits and cars the browser downloaded), the site's files the launcher kept, and
// the converter's downloaded tools, as browser/, site/ and toolchain/ in one folder. By default that is the per-user
// config folder (configDir); a player short of space on that drive puts it on another (#383):
//
//   - --data <dir> for this run, which wins over everything;
//   - else the folder picked in the game (Settings > Profile and data > Data, dataapi.go), saved in data-folder.json;
//   - else the default.
//
// The choice is saved in the default config folder, not beside the launcher: that folder is found the same way on
// every start before anything else is known, it is always writable, and it outlives updates, which swap the
// launcher's own folder (update_apply.go) and leave the macOS app signed and read-only. The log, the downloaded
// update and the macOS converter copy stay there too: they are small, and needed before the data folder is known.
//
// A change is put in place when the launcher starts, before anything opens the folder: the launcher that took the
// change ends the browser (its profile can't move while it runs) and starts a new launcher, which moves the data and
// opens the game again. Moving copies into an empty or new folder, checks the copy, and only then removes the old
// one; a failed move leaves the old data as it was and goes on with it.

const (
	// dataChoiceFile holds the saved choice, in the default config folder
	dataChoiceFile = "data-folder.json"
	// modHashesCacheFile holds the remembered mod package hashes, in the default config folder
	modHashesCacheFile = "mod-hashes.json"
	// importRecordsFile holds what the installed packages were converted from, in the default config folder
	importRecordsFile = "imports.json"
	// movingMarker sits in a folder data is being moved into: an unfinished move is the launcher's to clear
	movingMarker = ".librecorsa-moving"
	// stagingPrefix names a part while it is copied, before it is checked and renamed into place
	stagingPrefix = ".moving-"
)

// The parts of the data folder
const (
	partBrowser   = "browser"
	partSite      = "site"
	partToolchain = "toolchain"
)

// dataParts are the data folder's parts. The toolchain never moves: uv's cache and Python installs in it may hold
// their own absolute paths (assumed, not tried: a moved copy could break in ways only a conversion shows), so it is
// downloaded again in the new folder (the next conversion asks) and the old one removed.
var dataParts = []string{partBrowser, partSite, partToolchain}

// launcherOwnFiles are what the launcher itself keeps in the default config folder, beside the data: they never move,
// and don't make that folder count as holding anything when the data goes back there
var launcherOwnFiles = []string{logFileName, logFileName + ".1", "update", "converter", dataChoiceFile, moveLockFile, modHashesCacheFile, importRecordsFile}

// dataChoice is the saved choice (data-folder.json)
type dataChoice struct {
	// Dir is the data folder ("" the default)
	Dir string `json:"dir,omitempty"`
	// Pending is a change the player asked for, put in place at the next start
	Pending *pendingData `json:"pending,omitempty"`
	// LastError says why the last change didn't go through, for the game to show
	LastError string `json:"lastError,omitempty"`
}

// pendingData is a change of data folder
type pendingData struct {
	Dir string `json:"dir"`
	// Move: take the data along; else start on what the folder holds (nothing: a fresh start)
	Move bool `json:"move"`
}

func dataChoicePath(cfg string) string { return filepath.Join(cfg, dataChoiceFile) }

func modHashesCachePath(cfg string) string { return filepath.Join(cfg, modHashesCacheFile) }

func importRecordsPath(cfg string) string { return filepath.Join(cfg, importRecordsFile) }

// readDataChoice reads the saved choice in cfg: none when there is no file
func readDataChoice(cfg string) (dataChoice, error) {
	var c dataChoice
	b, err := os.ReadFile(dataChoicePath(cfg))
	if errors.Is(err, fs.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return dataChoice{}, fmt.Errorf("%s can't be read: %w", dataChoicePath(cfg), err)
	}
	if (c.Dir != "" && !filepath.IsAbs(c.Dir)) || (c.Pending != nil && !filepath.IsAbs(c.Pending.Dir)) {
		return dataChoice{}, fmt.Errorf("%s names a folder without its full path", dataChoicePath(cfg))
	}
	return c, nil
}

// writeDataChoice saves c in cfg (a new file put in place whole); an empty choice removes the file
func writeDataChoice(cfg string, c dataChoice) error {
	p := dataChoicePath(cfg)
	if c == (dataChoice{}) {
		if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(cfg, 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(cfg, dataChoiceFile+".*")
	if err != nil {
		return err
	}
	_, err = tmp.Write(append(b, '\n'))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), p)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// dataSource is where the data folder in use came from
type dataSource string

const (
	sourceDefault dataSource = "default"
	sourceSaved   dataSource = "saved"
	sourceFlag    dataSource = "flag"
)

// errDataMissing: the saved data folder isn't there (its drive unplugged, or it was deleted)
var errDataMissing = errors.New("the data folder isn't there")

// resolveDataRoot picks the data folder: --data when given, else the saved choice, else the default. A saved folder
// that isn't there is an error, never a quiet fall back to the default: an empty profile would look like lost saves.
func resolveDataRoot(flagValue string, given bool, choice dataChoice, defaultRoot string) (string, dataSource, error) {
	if given {
		if strings.TrimSpace(flagValue) == "" {
			return "", sourceFlag, errors.New("--data needs a folder")
		}
		dir, err := filepath.Abs(flagValue)
		return dir, sourceFlag, err
	}
	if choice.Dir != "" {
		dir := filepath.Clean(choice.Dir)
		if !isDir(dir) {
			return dir, sourceSaved, errDataMissing
		}
		return dir, sourceSaved, nil
	}
	return defaultRoot, sourceDefault, nil
}

// missingDataMessage is what the player is told when the saved data folder isn't there
func missingDataMessage(dir, cfg string) string {
	return fmt.Sprintf("LibreCorsa keeps its data in %s, which isn't there. Is its drive connected?\n\n"+
		"Connect it and start LibreCorsa again. To use the default folder instead, delete %s, or start LibreCorsa with --data <folder>.",
		dir, dataChoicePath(cfg))
}

// choiceFor is the saved form of a data folder: "" for the default
func choiceFor(dir, defaultRoot string) string {
	if samePath(dir, defaultRoot) {
		return ""
	}
	return dir
}

// ownedParts are the parts kept in the data folder: the site's files and the toolchain unless --cache or --toolchain
// put them elsewhere
func ownedParts(cacheGiven, toolchainGiven bool) []string {
	parts := []string{partBrowser}
	if !cacheGiven {
		parts = append(parts, partSite)
	}
	if !toolchainGiven {
		parts = append(parts, partToolchain)
	}
	return parts
}

// caseInsensitivePaths: the system's disks usually ignore letter case in names
var caseInsensitivePaths = runtime.GOOS == "windows" || runtime.GOOS == "darwin"

// samePath reports whether a and b are the same folder (the same file when both exist, else the same clean path,
// letter case aside on Windows and macOS, whose disks usually ignore it)
func samePath(a, b string) bool {
	ia, erra := os.Stat(a)
	ib, errb := os.Stat(b)
	if erra == nil && errb == nil {
		return os.SameFile(ia, ib)
	}
	a, b = filepath.Clean(a), filepath.Clean(b)
	if caseInsensitivePaths {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// dataTargetFor is the folder the data goes in when the player picks dir: a LibreCorsa folder inside it, unless it
// is one already, so the data never mixes with what the picked folder holds (D:\ becomes D:\LibreCorsa)
func dataTargetFor(dir string) string {
	dir = filepath.Clean(dir)
	if base := filepath.Base(dir); strings.EqualFold(base, appFolderName) || strings.EqualFold(base, dataFolderAltName) {
		return dir
	}
	return filepath.Join(dir, appFolderName)
}

// dataFolderAltName is the folder the data goes in when a LibreCorsa folder in the one picked is the launcher's own (a
// portable install in D:\LibreCorsa, and D:\ picked)
var dataFolderAltName = appFolderName + " Data"

// dataPlace is what checking a new data folder needs to know
type dataPlace struct {
	// cfg is the default config folder, defaultRoot the default data folder (the same folder) and current the one in use
	cfg, defaultRoot, current string
	// owned are the parts kept in the data folder (ownedParts)
	owned []string
	// forbidden are folders the data may not go in: the launcher's own (an update replaces it), the system's temporary one
	forbidden []string
}

// dataCheck is what a folder would do as the data folder
type dataCheck struct {
	// Dir is the folder the data would go in (dataTargetFor the one picked)
	Dir string `json:"dir"`
	// Default: it is the default folder
	Default bool `json:"default"`
	Exists  bool `json:"exists"`
	// HasData: it holds a LibreCorsa data folder already (switching to it uses that)
	HasData bool `json:"hasData"`
	// Need is the size of the data a move copies; Free the space on the folder's drive (-1 unknown)
	Need int64 `json:"need"`
	Free int64 `json:"free"`
	// CanSwitch: it can be used, starting on what it holds; CanMove: the data can be moved into it
	CanSwitch bool `json:"canSwitch"`
	CanMove   bool `json:"canMove"`
	// Problem and Message say why it can't be used at all; MoveProblem and MoveMessage why the data can't move there
	Problem     string `json:"problem,omitempty"`
	Message     string `json:"message,omitempty"`
	MoveProblem string `json:"moveProblem,omitempty"`
	MoveMessage string `json:"moveMessage,omitempty"`
}

// isForbidden reports whether dir is one of the forbidden folders, or inside or around one
func (pl dataPlace) isForbidden(dir string) bool {
	for _, f := range pl.forbidden {
		if f != "" && (isWithin(dir, f) || isWithin(f, dir)) {
			return true
		}
	}
	return false
}

// inForbidden reports whether dir is one of the forbidden folders or inside one
func (pl dataPlace) inForbidden(dir string) bool {
	for _, f := range pl.forbidden {
		if f != "" && isWithin(dir, f) {
			return true
		}
	}
	return false
}

// check looks at picked as the new data folder
func (pl dataPlace) check(picked string) dataCheck {
	if picked == "" || !filepath.IsAbs(picked) {
		return dataCheck{Dir: picked, Free: -1, Problem: "not-absolute", Message: "Give the folder's full path, such as D:\\Games."}
	}
	dir := dataTargetFor(picked)
	if dir != filepath.Clean(picked) && pl.isForbidden(dir) && !pl.inForbidden(picked) {
		dir = filepath.Join(filepath.Clean(picked), dataFolderAltName)
	}
	c := dataCheck{Dir: dir, Default: samePath(dir, pl.defaultRoot), Free: -1}
	fail := func(code, format string, args ...any) dataCheck {
		c.Problem, c.Message = code, fmt.Sprintf(format, args...)
		return c
	}
	if samePath(dir, pl.current) {
		return fail("same", "Your data is in this folder already.")
	}
	if isWithin(dir, pl.current) || isWithin(pl.current, dir) {
		return fail("nested", "Pick a folder outside the one your data is in now (%s).", pl.current)
	}
	if !c.Default && (isWithin(dir, pl.cfg) || isWithin(pl.cfg, dir)) {
		return fail("launcher", "LibreCorsa keeps its own files in %s. Pick a folder outside it.", pl.cfg)
	}
	for _, f := range pl.forbidden {
		if f != "" && (isWithin(dir, f) || isWithin(f, dir)) {
			return fail("launcher", "%s is a folder LibreCorsa or the system clears or replaces. Pick a folder outside it.", f)
		}
	}
	info, err := os.Stat(dir)
	switch {
	case err == nil && !info.IsDir():
		return fail("not-folder", "%s is a file, not a folder.", dir)
	case err == nil:
		c.Exists = true
	case !errors.Is(err, fs.ErrNotExist):
		return fail("not-writable", "I can't use %s: %v", dir, err)
	}
	near := nearestExisting(dir)
	if near == "" {
		return fail("not-writable", "%s isn't on a drive I can find.", dir)
	}
	if err := canWriteIn(near); err != nil {
		return fail("not-writable", "I can't write to %s: %v", near, err)
	}
	c.CanSwitch = true
	state := folderState(dir, c.Default)
	c.HasData = state.hasData
	for _, p := range pl.owned {
		if p != partToolchain {
			c.Need += dataSize(filepath.Join(pl.current, p))
		}
	}
	if free, err := freeSpace(near); err == nil {
		c.Free = int64(min(free, uint64(1)<<62))
	}
	switch {
	case state.hasData && !state.ours:
		c.MoveProblem, c.MoveMessage = "has-data", "That folder has LibreCorsa data in it already. Use it as it is, or pick an empty folder to move yours into."
	case !state.empty && !state.ours:
		c.MoveProblem, c.MoveMessage = "not-empty", "That folder has files in it. Moving your data needs an empty or new folder."
	case c.Free >= 0 && c.Free < c.Need+moveMargin && !sameVolume(pl.current, near):
		c.MoveProblem, c.MoveMessage = "no-space", fmt.Sprintf("That drive has %s free, and your data takes %s.", byteSize(c.Free), byteSize(c.Need))
	default:
		c.CanMove = true
	}
	return c
}

// moveMargin is the room left on a drive after a move
const moveMargin = 256 << 20

// byteSize says n bytes for people
func byteSize(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.0f MB", float64(n)/(1<<20))
	default:
		return fmt.Sprintf("%d KB", (n+1023)/1024)
	}
}

// nearestExisting is dir, or the closest folder above it that exists ("" when none does)
func nearestExisting(dir string) string {
	for {
		if isDir(dir) {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

// canWriteIn tries a file in dir
func canWriteIn(dir string) error {
	f, err := os.CreateTemp(dir, ".librecorsa-write-*")
	if err != nil {
		return err
	}
	name := f.Name()
	f.Close()
	return os.Remove(name)
}

// dirState is what a folder holds
type dirState struct {
	// empty: nothing (the launcher's own files aside in the default folder); hasData: a part of a data folder;
	// ours: an unfinished move into it, which the launcher may clear
	empty, hasData, ours bool
}

func folderState(dir string, isDefault bool) dirState {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return dirState{empty: errors.Is(err, fs.ErrNotExist)}
	}
	st := dirState{empty: true}
	for _, e := range entries {
		name := e.Name()
		switch {
		case name == movingMarker:
			st.ours = true
		case isDefault && slices.Contains(launcherOwnFiles, name):
			continue
		case e.IsDir() && slices.Contains(dataParts, name):
			st.hasData = true
		}
		if name != movingMarker {
			st.empty = false
		}
	}
	return st
}

// dataSize is the size of the regular files under dir (0 when it isn't there)
func dataSize(dir string) int64 {
	n, _, _ := tally(dir)
	return n
}

// tally counts the regular files under dir and their bytes
func tally(dir string) (bytes int64, files int, err error) {
	err = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type().IsRegular() {
			info, err := d.Info()
			if err != nil {
				return err
			}
			bytes += info.Size()
			files++
		}
		return nil
	})
	if errors.Is(err, fs.ErrNotExist) {
		err = nil
	}
	return bytes, files, err
}

// copyExact copies a folder's folders and regular files to dst, which must not exist, keeping their permissions (a
// browser profile is the player's alone) and times. Links and anything else are left behind: in a browser profile
// those are its lock, which means nothing once the browser has ended.
func copyExact(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		info, err := os.Lstat(p)
		if err != nil {
			return err
		}
		switch {
		case info.IsDir():
			if rel == "." {
				if err := os.Mkdir(target, info.Mode().Perm()|0o700); err != nil {
					return err
				}
			} else if err := os.MkdirAll(target, info.Mode().Perm()|0o700); err != nil {
				return err
			}
			return os.Chmod(target, info.Mode().Perm()|0o700)
		case info.Mode().IsRegular():
			if err := copyFileExact(p, target, info.Mode().Perm()|0o600); err != nil {
				return err
			}
			mt := info.ModTime()
			return os.Chtimes(target, mt, mt)
		}
		return nil
	})
}

func copyFileExact(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if serr := out.Sync(); err == nil {
		err = serr
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return err
}

// sameTree checks a copy: as many regular files, as many bytes
func sameTree(src, dst string) error {
	sb, sf, err := tally(src)
	if err != nil {
		return err
	}
	db, df, err := tally(dst)
	if err != nil {
		return err
	}
	if sb != db || sf != df {
		return fmt.Errorf("the copy has %d files (%d bytes) where there are %d (%d bytes)", df, db, sf, sb)
	}
	return nil
}

// placedData is data put in a new folder, until the choice is saved (finish removes the old data) or isn't (undo
// puts it back as it was)
type placedData struct {
	undo   func() error
	finish func() []error
}

// placeData puts the owned parts of from into to, which must be empty, new, or left by an unfinished move. Each part
// is renamed when from and to are on one drive, else copied under a staging name, checked, and renamed into place.
// The toolchain doesn't move (dataParts): the old one goes once the move is saved. On failure from is as it was, and
// to holds nothing of the move.
func placeData(from, to string, owned []string, isDefault bool) (*placedData, error) {
	st := folderState(to, isDefault)
	// Parts an unfinished move renamed into to already: they are the only copy, and count as placed
	var already []string
	if st.ours {
		var err error
		if already, err = recoverUnfinished(from, to, isDefault); err != nil {
			return nil, err
		}
	} else if !st.empty {
		return nil, fmt.Errorf("%s isn't empty", to)
	}
	created := !isDir(to)
	if err := os.MkdirAll(to, 0o755); err != nil {
		return nil, err
	}
	marker := filepath.Join(to, movingMarker)
	if err := os.WriteFile(marker, []byte("LibreCorsa is moving its data here.\n"), 0o644); err != nil {
		return nil, err
	}
	renamed := already
	var copied, dropped []string
	undo := func() error {
		var errs []error
		for i := len(renamed) - 1; i >= 0; i-- {
			if err := os.Rename(filepath.Join(to, renamed[i]), filepath.Join(from, renamed[i])); err != nil {
				errs = append(errs, err)
			}
		}
		for _, p := range copied {
			if err := os.RemoveAll(filepath.Join(to, p)); err != nil {
				errs = append(errs, err)
			}
		}
		if len(errs) == 0 {
			os.Remove(marker)
			if created {
				os.Remove(to)
			}
		}
		return errors.Join(errs...)
	}
	fail := func(err error) (*placedData, error) {
		if uerr := undo(); uerr != nil {
			return nil, fmt.Errorf("%w (and putting things back failed: %v; your data is still in %s)", err, uerr, from)
		}
		return nil, err
	}
	for _, part := range owned {
		src := filepath.Join(from, part)
		if !isDir(src) {
			continue
		}
		if part == partToolchain {
			dropped = append(dropped, part)
			continue
		}
		dst := filepath.Join(to, part)
		if err := renameDir(src, dst); err == nil {
			renamed = append(renamed, part)
			continue
		}
		staged := filepath.Join(to, stagingPrefix+part)
		if err := copyExact(src, staged); err != nil {
			os.RemoveAll(staged)
			return fail(fmt.Errorf("copying %s: %w", src, err))
		}
		if err := sameTree(src, staged); err != nil {
			os.RemoveAll(staged)
			return fail(fmt.Errorf("checking the copy of %s: %w", src, err))
		}
		if err := os.Rename(staged, dst); err != nil {
			os.RemoveAll(staged)
			return fail(err)
		}
		copied = append(copied, part)
	}
	// The marker stays until the choice is saved (finish): a move cut short before then is still known as one
	return &placedData{
		undo: undo,
		finish: func() []error {
			var errs []error
			if err := os.Remove(marker); err != nil {
				errs = append(errs, err)
			}
			for _, p := range append(copied, dropped...) {
				if err := os.RemoveAll(filepath.Join(from, p)); err != nil {
					errs = append(errs, err)
				}
			}
			return errs
		},
	}, nil
}

// renameDir moves a part on one drive (a variable so the tests can make it fail, as across drives)
var renameDir = os.Rename

// recoverUnfinished picks up a move into to that was cut short. Staging copies go. A part in to whose original is
// still in from is a copy left over, and goes too; one whose original is gone was renamed there, is the only copy,
// and stays (returned as placed). Anything else in to means it isn't the launcher's to touch.
func recoverUnfinished(from, to string, isDefault bool) (placed []string, err error) {
	for _, p := range dataParts {
		if err := os.RemoveAll(filepath.Join(to, stagingPrefix+p)); err != nil {
			return nil, err
		}
		if !isDir(filepath.Join(to, p)) {
			continue
		}
		if isDir(filepath.Join(from, p)) {
			if err := os.RemoveAll(filepath.Join(to, p)); err != nil {
				return nil, err
			}
			continue
		}
		placed = append(placed, p)
	}
	entries, err := os.ReadDir(to)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		name := e.Name()
		if name == movingMarker || slices.Contains(placed, name) || (isDefault && slices.Contains(launcherOwnFiles, name)) {
			continue
		}
		return nil, fmt.Errorf("%s has %s in it, which an earlier move didn't leave", to, name)
	}
	return placed, nil
}

// moveLockFile, in the config folder, holds the number of the launcher changing the data folder: a launcher on
// another port, which the port held doesn't keep out, leaves the change to it
const moveLockFile = "data-move.lock"

// errMoveLocked: another launcher is changing the data folder
var errMoveLocked = errors.New("another LibreCorsa is changing the data folder")

// lockDataMove takes the move's lock in cfg, unless a launcher that is still running has it; unlock lets it go
func lockDataMove(cfg string) (unlock func(), err error) {
	p := filepath.Join(cfg, moveLockFile)
	for range 2 {
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err == nil {
			fmt.Fprintf(f, "%d\n", os.Getpid())
			f.Close()
			return func() { os.Remove(p) }, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		b, _ := os.ReadFile(p)
		var pid int
		if _, perr := fmt.Sscan(string(b), &pid); perr == nil && pid > 0 && pid != os.Getpid() && processAlive(pid) {
			return nil, errMoveLocked
		}
		// Left by a launcher that ended
		os.Remove(p)
	}
	return nil, errMoveLocked
}

// errProfileInUse: the browser still runs on the profile, which can't move under it
var errProfileInUse = errors.New("the game's browser is still open")

// applyDataChange puts the change saved in choice in place, from the data folder in use: it returns the folder to
// use from now on, and why the change didn't go through (the data then stays where it was, and the change is
// dropped, except when the browser was still open: then it waits for the next start). notes are what went wrong
// after the change was saved (old files that couldn't be removed).
func applyDataChange(cfg, defaultRoot, from string, choice dataChoice, owned []string, inUse func(profile string) bool) (root string, notes []error, err error) {
	p := choice.Pending
	if p == nil {
		return from, nil, nil
	}
	to := filepath.Clean(p.Dir)
	keep := dataChoice{Dir: choiceFor(from, defaultRoot)}
	failed := func(err error) (string, []error, error) {
		keep.LastError = err.Error()
		if werr := writeDataChoice(cfg, keep); werr != nil {
			err = errors.Join(err, werr)
		}
		return from, nil, err
	}
	isDefault := samePath(to, defaultRoot)
	if samePath(to, from) {
		return failed(errors.New("the data is in that folder already"))
	}
	saved := dataChoice{Dir: choiceFor(to, defaultRoot)}
	if !p.Move {
		if err := os.MkdirAll(to, 0o755); err != nil {
			return failed(err)
		}
		if err := writeDataChoice(cfg, saved); err != nil {
			return failed(err)
		}
		return to, nil, nil
	}
	if slices.Contains(owned, partBrowser) && inUse(filepath.Join(from, partBrowser)) {
		return from, nil, errProfileInUse
	}
	unlock, err := lockDataMove(cfg)
	if err != nil {
		return from, nil, err
	}
	defer unlock()
	placed, err := placeData(from, to, owned, isDefault)
	if err != nil {
		return failed(err)
	}
	if err := writeDataChoice(cfg, saved); err != nil {
		if uerr := placed.undo(); uerr != nil {
			err = fmt.Errorf("%w (and putting the data back failed: %v)", err, uerr)
		}
		return failed(err)
	}
	return to, placed.finish(), nil
}
