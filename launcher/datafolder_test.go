package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestResolveDataRootPrecedence(t *testing.T) {
	base := t.TempDir()
	def := filepath.Join(base, "config", "LibreCorsa")
	saved := filepath.Join(base, "saved", "LibreCorsa")
	os.MkdirAll(saved, 0o755)
	flagged := filepath.Join(base, "flag")
	cases := []struct {
		name     string
		flag     string
		given    bool
		choice   dataChoice
		want     string
		wantFrom dataSource
	}{
		{"nothing: the default", "", false, dataChoice{}, def, sourceDefault},
		{"a saved choice", "", false, dataChoice{Dir: saved}, saved, sourceSaved},
		{"the flag over a saved choice", flagged, true, dataChoice{Dir: saved}, flagged, sourceFlag},
		{"the flag alone", flagged, true, dataChoice{}, flagged, sourceFlag},
		{"a change waiting starts on the old folder", "", false, dataChoice{Dir: saved, Pending: &pendingData{Dir: flagged}}, saved, sourceSaved},
	}
	for _, c := range cases {
		got, from, err := resolveDataRoot(c.flag, c.given, c.choice, def)
		if err != nil || got != c.want || from != c.wantFrom {
			t.Errorf("%s: %q %q %v, want %q %q", c.name, got, from, err, c.want, c.wantFrom)
		}
	}
	// A relative --data is taken from the working directory
	if got, _, err := resolveDataRoot("rel", true, dataChoice{}, def); err != nil || !filepath.IsAbs(got) {
		t.Errorf("relative flag: %q %v", got, err)
	}
	if _, _, err := resolveDataRoot(" ", true, dataChoice{}, def); err == nil {
		t.Error("--data with no folder is taken")
	}
	// A saved folder that isn't there (its drive unplugged) is an error, never the default
	gone := filepath.Join(base, "unplugged", "LibreCorsa")
	if got, _, err := resolveDataRoot("", false, dataChoice{Dir: gone}, def); !errors.Is(err, errDataMissing) || got != gone {
		t.Errorf("missing saved folder: %q %v", got, err)
	}
	// The flag still works then
	if got, _, err := resolveDataRoot(flagged, true, dataChoice{Dir: gone}, def); err != nil || got != flagged {
		t.Errorf("flag over a missing saved folder: %q %v", got, err)
	}
}

func TestDataChoiceFile(t *testing.T) {
	cfg := filepath.Join(t.TempDir(), "LibreCorsa")
	if c, err := readDataChoice(cfg); err != nil || c != (dataChoice{}) {
		t.Fatalf("no file: %+v %v", c, err)
	}
	other := filepath.Join(t.TempDir(), "LibreCorsa")
	want := dataChoice{Dir: other, Pending: &pendingData{Dir: filepath.Join(other, "x"), Move: true}, LastError: "no"}
	if err := writeDataChoice(cfg, want); err != nil {
		t.Fatal(err)
	}
	got, err := readDataChoice(cfg)
	if err != nil || got.Dir != want.Dir || got.Pending == nil || *got.Pending != *want.Pending || got.LastError != "no" {
		t.Fatalf("read back %+v %v", got, err)
	}
	// Written whole: no temporary file left beside it
	entries, _ := os.ReadDir(cfg)
	if len(entries) != 1 {
		t.Errorf("left %v", entries)
	}
	// Nothing to save removes it
	if err := writeDataChoice(cfg, dataChoice{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dataChoicePath(cfg)); !os.IsNotExist(err) {
		t.Errorf("an empty choice left the file: %v", err)
	}
	if err := writeDataChoice(cfg, dataChoice{}); err != nil {
		t.Errorf("removing it again: %v", err)
	}
	// A broken file, or one naming a folder without its full path, is an error
	os.WriteFile(dataChoicePath(cfg), []byte("{"), 0o644)
	if _, err := readDataChoice(cfg); err == nil {
		t.Error("a broken file was read")
	}
	os.WriteFile(dataChoicePath(cfg), []byte(`{"dir":"relative/LibreCorsa"}`), 0o644)
	if _, err := readDataChoice(cfg); err == nil {
		t.Error("a relative folder was taken")
	}
}

func TestDataTargetFor(t *testing.T) {
	root := filepath.Join(t.TempDir(), "drive")
	cases := map[string]string{
		root:                                       filepath.Join(root, "LibreCorsa"),
		filepath.Join(root, "Games"):               filepath.Join(root, "Games", "LibreCorsa"),
		filepath.Join(root, "LibreCorsa"):          filepath.Join(root, "LibreCorsa"),
		filepath.Join(root, "librecorsa") + "/":    filepath.Join(root, "librecorsa"),
		filepath.Join(root, "Games", "LibreCorsa"): filepath.Join(root, "Games", "LibreCorsa"),
	}
	for in, want := range cases {
		if got := dataTargetFor(in); got != want {
			t.Errorf("dataTargetFor(%q) = %q, want %q", in, got, want)
		}
	}
}

// dataFixture is a default data folder with a profile, the site's files, the toolchain and the launcher's own files
type dataFixture struct {
	base, cfg string
	place     dataPlace
}

func newDataFixture(t *testing.T) dataFixture {
	t.Helper()
	base := t.TempDir()
	cfg := filepath.Join(base, "config", "LibreCorsa")
	writeTree(t, cfg, map[string]string{
		"browser/Default/Preferences":            `{"x":1}`,
		"browser/Default/IndexedDB/a.leveldb/01": strings.Repeat("s", 4096),
		"browser/Local State":                    "{}",
		"site/files/play.html":                   "<html>",
		"site/meta/play.html.json":               "{}",
		"toolchain/uv-0.13.9/uv":                 "uv",
		"launcher.log":                           "log",
		"update/state.json":                      "{}",
		"converter/converter.json":               "{}",
	})
	os.Chmod(filepath.Join(cfg, "browser"), 0o700)
	if runtime.GOOS != "windows" {
		// A running browser's lock: a link, which never moves
		os.Symlink("host-1", filepath.Join(cfg, "browser", "SingletonLock"))
	}
	return dataFixture{base: base, cfg: cfg, place: dataPlace{
		cfg: cfg, defaultRoot: cfg, current: cfg, owned: ownedParts(false, false),
		forbidden: []string{filepath.Join(base, "app")},
	}}
}

func writeTree(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCheckDataFolder(t *testing.T) {
	f := newDataFixture(t)
	pl := f.place
	newDrive := filepath.Join(f.base, "D")
	os.MkdirAll(newDrive, 0o755)

	c := pl.check(newDrive)
	if c.Problem != "" || !c.CanSwitch || !c.CanMove || c.Dir != filepath.Join(newDrive, "LibreCorsa") || c.Exists {
		t.Errorf("a new folder: %+v", c)
	}
	if want := int64(len(`{"x":1}`) + 4096 + 2 + len("<html>") + 2); c.Need != want {
		t.Errorf("need %d, want %d (the profile and the site's files, not the toolchain)", c.Need, want)
	}
	if c.Free <= 0 {
		t.Errorf("free %d", c.Free)
	}

	problems := map[string]string{
		"":                                    "not-absolute",
		"relative":                            "not-absolute",
		f.cfg:                                 "same",
		filepath.Join(f.cfg, "browser"):       "nested",
		filepath.Dir(f.cfg):                   "same",
		filepath.Join(f.base, "app", "games"): "launcher",
	}
	for in, want := range problems {
		if got := pl.check(in); got.Problem != want || got.CanSwitch || got.CanMove || got.Message == "" {
			t.Errorf("check(%q) = %+v, want %s", in, got, want)
		}
	}
	// A file where the folder would be
	file := filepath.Join(f.base, "F")
	os.MkdirAll(file, 0o755)
	os.WriteFile(filepath.Join(file, "LibreCorsa"), []byte("x"), 0o644)
	if got := pl.check(file); got.Problem != "not-folder" {
		t.Errorf("a file: %+v", got)
	}
	// A folder with other things in it can be used, starting fresh, but nothing moves into it
	busy := filepath.Join(f.base, "busy", "LibreCorsa")
	writeTree(t, busy, map[string]string{"notes.txt": "mine"})
	if got := pl.check(busy); !got.CanSwitch || got.CanMove || got.MoveProblem != "not-empty" || got.HasData {
		t.Errorf("a folder with files: %+v", got)
	}
	// One with LibreCorsa data is used as it is
	other := filepath.Join(f.base, "other", "LibreCorsa")
	writeTree(t, other, map[string]string{"browser/Local State": "{}"})
	if got := pl.check(other); !got.CanSwitch || got.CanMove || got.MoveProblem != "has-data" || !got.HasData {
		t.Errorf("a folder with data: %+v", got)
	}
	// An unfinished move is the launcher's to clear
	unfinished := filepath.Join(f.base, "unfinished", "LibreCorsa")
	writeTree(t, unfinished, map[string]string{movingMarker: "", ".moving-browser/x": "half"})
	if got := pl.check(unfinished); !got.CanMove {
		t.Errorf("an unfinished move: %+v", got)
	}
	// From elsewhere, back to the default folder: the launcher's own files there don't count
	away := pl
	away.current = filepath.Join(newDrive, "LibreCorsa")
	os.RemoveAll(filepath.Join(f.cfg, "browser"))
	os.RemoveAll(filepath.Join(f.cfg, "site"))
	os.RemoveAll(filepath.Join(f.cfg, "toolchain"))
	if got := away.check(filepath.Dir(f.cfg)); !got.Default || !got.CanMove || got.Dir != f.cfg {
		t.Errorf("back to the default: %+v", got)
	}
	// Inside the launcher's own folder (beside the update) is refused
	if got := away.check(filepath.Join(f.cfg, "update")); got.Problem != "launcher" {
		t.Errorf("inside the config folder: %+v", got)
	}
	if runtime.GOOS != "windows" && os.Getuid() != 0 {
		locked := filepath.Join(f.base, "locked")
		os.MkdirAll(locked, 0o500)
		defer os.Chmod(locked, 0o755)
		if got := pl.check(locked); got.Problem != "not-writable" {
			t.Errorf("a folder I can't write to: %+v", got)
		}
	}
}

// moveCase runs a change from the fixture's default folder
func moveCase(t *testing.T, f dataFixture, to string, move bool, inUse bool) (string, []error, error) {
	t.Helper()
	choice := dataChoice{Pending: &pendingData{Dir: to, Move: move}}
	if err := writeDataChoice(f.cfg, choice); err != nil {
		t.Fatal(err)
	}
	return applyDataChange(f.cfg, f.cfg, f.cfg, choice, f.place.owned, func(string) bool { return inUse })
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("%v", err)
	}
	return string(b)
}

func TestMoveDataAcrossDrives(t *testing.T) {
	for _, crossDrive := range []bool{true, false} {
		f := newDataFixture(t)
		if crossDrive {
			renameDir = func(string, string) error { return errors.New("another drive") }
		}
		to := filepath.Join(f.base, "D", "LibreCorsa")
		root, notes, err := moveCase(t, f, to, true, false)
		renameDir = os.Rename
		if err != nil || root != to || len(notes) != 0 {
			t.Fatalf("cross-drive %v: %q %v %v", crossDrive, root, notes, err)
		}
		if got := readFile(t, filepath.Join(to, "browser", "Default", "Preferences")); got != `{"x":1}` {
			t.Errorf("profile: %q", got)
		}
		if got := readFile(t, filepath.Join(to, "site", "files", "play.html")); got != "<html>" {
			t.Errorf("site: %q", got)
		}
		if runtime.GOOS != "windows" {
			if info, err := os.Stat(filepath.Join(to, "browser")); err != nil || info.Mode().Perm() != 0o700 {
				t.Errorf("the profile isn't the player's alone: %v %v", info.Mode(), err)
			}
			if _, err := os.Lstat(filepath.Join(to, "browser", "SingletonLock")); crossDrive && err == nil {
				t.Error("the browser's lock was copied")
			}
		}
		// The toolchain is downloaded again there, not moved; the old one goes
		if isDir(filepath.Join(to, "toolchain")) || isDir(filepath.Join(f.cfg, "toolchain")) {
			t.Error("the toolchain moved, or stayed")
		}
		// Only the parts left; the launcher's own files stay
		for _, p := range []string{"browser", "site"} {
			if isDir(filepath.Join(f.cfg, p)) {
				t.Errorf("the old %s stayed", p)
			}
		}
		for _, p := range []string{"launcher.log", "update/state.json", "converter/converter.json"} {
			if _, err := os.Stat(filepath.Join(f.cfg, p)); err != nil {
				t.Errorf("the launcher's own %s went: %v", p, err)
			}
		}
		for _, p := range []string{movingMarker, stagingPrefix + "browser", stagingPrefix + "site"} {
			if _, err := os.Lstat(filepath.Join(to, p)); err == nil {
				t.Errorf("%s left in the new folder", p)
			}
		}
		if c, err := readDataChoice(f.cfg); err != nil || c.Dir != to || c.Pending != nil || c.LastError != "" {
			t.Errorf("saved %+v %v", c, err)
		}
		// And back to the default: the choice file goes
		f.place.current = to
		choice := dataChoice{Dir: to, Pending: &pendingData{Dir: f.cfg, Move: true}}
		writeDataChoice(f.cfg, choice)
		root, _, err = applyDataChange(f.cfg, f.cfg, to, choice, f.place.owned, func(string) bool { return false })
		if err != nil || root != f.cfg || readFile(t, filepath.Join(f.cfg, "browser", "Default", "Preferences")) != `{"x":1}` {
			t.Fatalf("back: %q %v", root, err)
		}
		if _, err := os.Stat(dataChoicePath(f.cfg)); !os.IsNotExist(err) {
			t.Errorf("back at the default, the choice stayed: %v", err)
		}
	}
}

func TestFailedMoveKeepsTheData(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("makes a file unreadable with its permissions")
	}
	f := newDataFixture(t)
	renameDir = func(string, string) error { return errors.New("another drive") }
	defer func() { renameDir = os.Rename }()
	// The site's files copy after the profile: one can't be read
	bad := filepath.Join(f.cfg, "site", "meta", "play.html.json")
	os.Chmod(bad, 0)
	defer os.Chmod(bad, 0o644)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	root, _, err := moveCase(t, f, to, true, false)
	if err == nil || root != f.cfg {
		t.Fatalf("a failed copy: %q %v", root, err)
	}
	// The old data as it was, the new folder as it was found (not there), the change dropped with why
	if readFile(t, filepath.Join(f.cfg, "browser", "Default", "Preferences")) != `{"x":1}` || !isDir(filepath.Join(f.cfg, "toolchain")) {
		t.Error("the old data was touched")
	}
	if _, err := os.Stat(to); !os.IsNotExist(err) {
		t.Errorf("the new folder holds a half move: %v", err)
	}
	c, _ := readDataChoice(f.cfg)
	if c.Pending != nil || c.Dir != "" || !strings.Contains(c.LastError, "copying") {
		t.Errorf("saved %+v", c)
	}
}

func TestMoveWaitsForTheBrowser(t *testing.T) {
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	root, _, err := moveCase(t, f, to, true, true)
	if !errors.Is(err, errProfileInUse) || root != f.cfg || isDir(to) {
		t.Fatalf("with the browser open: %q %v", root, err)
	}
	// The change waits for the next start
	if c, _ := readDataChoice(f.cfg); c.Pending == nil || c.Pending.Dir != to {
		t.Errorf("saved %+v", c)
	}
}

func TestSwitchDataFolder(t *testing.T) {
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	// A fresh start elsewhere: nothing moves, the old data stays where it is
	root, _, err := moveCase(t, f, to, false, true)
	if err != nil || root != to || !isDir(to) || !isDir(filepath.Join(f.cfg, "browser")) {
		t.Fatalf("switch: %q %v", root, err)
	}
	if c, _ := readDataChoice(f.cfg); c.Dir != to || c.Pending != nil {
		t.Errorf("saved %+v", c)
	}
}

func TestMoveClearsAnUnfinishedMove(t *testing.T) {
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	writeTree(t, to, map[string]string{movingMarker: "", "browser/half": "x", stagingPrefix + "site/half": "x"})
	renameDir = func(string, string) error { return errors.New("another drive") }
	defer func() { renameDir = os.Rename }()
	if root, _, err := moveCase(t, f, to, true, false); err != nil || root != to {
		t.Fatalf("%q %v", root, err)
	}
	if _, err := os.Stat(filepath.Join(to, "browser", "half")); !os.IsNotExist(err) {
		t.Error("the unfinished move's files stayed")
	}
	if readFile(t, filepath.Join(to, "browser", "Local State")) != "{}" {
		t.Error("the profile didn't arrive")
	}
}

func TestMoveRefusesAFolderWithFiles(t *testing.T) {
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	writeTree(t, to, map[string]string{"notes.txt": "mine"})
	if root, _, err := moveCase(t, f, to, true, false); err == nil || root != f.cfg {
		t.Fatalf("%q %v", root, err)
	}
	if readFile(t, filepath.Join(to, "notes.txt")) != "mine" || !isDir(filepath.Join(f.cfg, "browser")) {
		t.Error("something was touched")
	}
}

func TestOwnedParts(t *testing.T) {
	if got := strings.Join(ownedParts(false, false), ","); got != "browser,site,toolchain" {
		t.Error(got)
	}
	if got := strings.Join(ownedParts(true, true), ","); got != "browser" {
		t.Error(got)
	}
}

func TestMoveKeepsAPartAnUnfinishedMoveRenamed(t *testing.T) {
	// A move cut short after the profile was renamed in: the only copy is in the new folder
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	os.MkdirAll(to, 0o755)
	if err := os.Rename(filepath.Join(f.cfg, "browser"), filepath.Join(to, "browser")); err != nil {
		t.Fatal(err)
	}
	writeTree(t, to, map[string]string{movingMarker: "", stagingPrefix + "site/half": "x"})
	renameDir = func(string, string) error { return errors.New("another drive") }
	defer func() { renameDir = os.Rename }()
	if root, _, err := moveCase(t, f, to, true, false); err != nil || root != to {
		t.Fatalf("%q %v", root, err)
	}
	if readFile(t, filepath.Join(to, "browser", "Default", "Preferences")) != `{"x":1}` {
		t.Error("the profile renamed in by the unfinished move was lost")
	}
	if readFile(t, filepath.Join(to, "site", "files", "play.html")) != "<html>" {
		t.Error("the site's files didn't arrive")
	}
	for _, p := range []string{movingMarker, stagingPrefix + "site"} {
		if _, err := os.Lstat(filepath.Join(to, p)); err == nil {
			t.Errorf("%s stayed", p)
		}
	}
}

func TestUnfinishedMoveFailingPutsItBack(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("makes a file unreadable with its permissions")
	}
	// The profile renamed in by an unfinished move goes back when the retry fails
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	os.MkdirAll(to, 0o755)
	os.Rename(filepath.Join(f.cfg, "browser"), filepath.Join(to, "browser"))
	writeTree(t, to, map[string]string{movingMarker: ""})
	renameDir = func(string, string) error { return errors.New("another drive") }
	defer func() { renameDir = os.Rename }()
	bad := filepath.Join(f.cfg, "site", "meta", "play.html.json")
	os.Chmod(bad, 0)
	defer os.Chmod(bad, 0o644)
	if root, _, err := moveCase(t, f, to, true, false); err == nil || root != f.cfg {
		t.Fatalf("%q %v", root, err)
	}
	if readFile(t, filepath.Join(f.cfg, "browser", "Default", "Preferences")) != `{"x":1}` {
		t.Error("the profile isn't back where the data stays")
	}
}

func TestMoveLock(t *testing.T) {
	f := newDataFixture(t)
	to := filepath.Join(f.base, "D", "LibreCorsa")
	// Another launcher, still running, is changing the folder: the change waits
	os.WriteFile(filepath.Join(f.cfg, moveLockFile), []byte(fmt.Sprintf("%d\n", os.Getppid())), 0o644)
	if root, _, err := moveCase(t, f, to, true, false); !errors.Is(err, errMoveLocked) || root != f.cfg || isDir(to) {
		t.Fatalf("locked: %q %v", root, err)
	}
	if c, _ := readDataChoice(f.cfg); c.Pending == nil {
		t.Error("the change was dropped")
	}
	// One left by a launcher that ended is taken, and let go after
	os.WriteFile(filepath.Join(f.cfg, moveLockFile), []byte("999999999\n"), 0o644)
	if root, _, err := moveCase(t, f, to, true, false); err != nil || root != to {
		t.Fatalf("stale lock: %q %v", root, err)
	}
	if _, err := os.Stat(filepath.Join(f.cfg, moveLockFile)); !os.IsNotExist(err) {
		t.Errorf("the lock stayed: %v", err)
	}
}

func TestPortableInstallPick(t *testing.T) {
	// The launcher unzipped in D:\LibreCorsa, and D:\ picked: the data goes beside it, not in it
	f := newDataFixture(t)
	drive := filepath.Join(f.base, "D")
	app := filepath.Join(drive, "LibreCorsa")
	os.MkdirAll(app, 0o755)
	pl := f.place
	pl.forbidden = []string{app}
	if c := pl.check(drive); c.Problem != "" || c.Dir != filepath.Join(drive, dataFolderAltName) || !c.CanMove {
		t.Errorf("D:\\ with the launcher in D:\\LibreCorsa: %+v", c)
	}
	// The launcher's own folder itself, or one inside it, is still refused
	for _, in := range []string{app, filepath.Join(app, "game")} {
		if c := pl.check(in); c.Problem != "launcher" {
			t.Errorf("check(%q): %+v", in, c)
		}
	}
	if got := dataTargetFor(filepath.Join(drive, dataFolderAltName)); got != filepath.Join(drive, dataFolderAltName) {
		t.Errorf("the other name picked again: %q", got)
	}
}
