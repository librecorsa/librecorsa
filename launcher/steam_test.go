package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Every test here works in temporary folders: getenv is a fake, so the Steam found is the test's, never this
// computer's.

// testArt is a release's art folder with stand-in pictures
func testArt(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "art")
	files := map[string]string{"librecorsa-icon.ico": "ico", "librecorsa-icon-512.png": "icon", "librecorsa-icon-256.png": "icon256", "librecorsa-logo.svg": "svg"}
	for _, a := range steamGridArt {
		files[a.file] = "art:" + a.file
	}
	writeFiles(t, dir, files)
	return dir
}

// testSteam is a Steam install in a temporary folder with two accounts (and folders that aren't accounts), for a
// launcher at exe
func testSteam(t *testing.T, goos, exe string) (*steam, string) {
	t.Helper()
	root := filepath.Join(t.TempDir(), "Steam")
	for _, d := range []string{"userdata/12345/config", "userdata/67890", "userdata/0/config", "userdata/anonymous", "userdata/0042"} {
		if err := os.MkdirAll(filepath.Join(root, filepath.FromSlash(d)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	s := &steam{
		goos:         goos,
		home:         t.TempDir(),
		getenv:       func(k string) string { return map[string]string{steamDirEnv: root}[k] },
		registryPath: func() string { return "" },
		running:      func() (bool, error) { return false, nil },
		exe:          exe,
		artDir:       testArt(t),
	}
	return s, root
}

const linuxExe = "/home/p/Games/LibreCorsa/librecorsa"

func readVDF(t *testing.T, file string) (*vdfFile, *vdfNode) {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	f, err := parseVDF(b)
	if err != nil {
		t.Fatal(err)
	}
	return f, field(f.Fields, "shortcuts")
}

// A shortcut's id as Steam and the tools make it, checked against an entry BoilR wrote (steam_shortcuts_util's test
// data): crc32 of the quoted Exe and the name, top bit set
func TestSteamAppID(t *testing.T) {
	if got := steamAppID(`"F:\EpicExtra\Pikuniku\Pikuniku.exe"`, "Pikuniku"); got != 3523988786 {
		t.Errorf("steamAppID = %d", got)
	}
	if got := steamAppID(`"/x"`, "y"); got&0x80000000 == 0 {
		t.Errorf("top bit not set: %#x", got)
	}
}

func TestSteamAccounts(t *testing.T) {
	_, root := testSteam(t, "linux", linuxExe)
	writeFiles(t, filepath.Join(root, "userdata"), map[string]string{"999": "a file, not an account"})
	if got := steamAccounts(root); !slices.Equal(got, []string{"12345", "67890"}) {
		t.Errorf("accounts %q", got)
	}
	if got := steamAccounts(t.TempDir()); len(got) != 0 {
		t.Errorf("accounts without userdata: %q", got)
	}
}

func TestSteamAddKeepsEveryOtherEntry(t *testing.T) {
	s, root := testSteam(t, "linux", linuxExe)
	fixture := shortcutsFixture()
	file := shortcutsFile(root, "12345")
	if err := os.WriteFile(file, fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	if st := s.status(); !st.Available || !st.Found || st.Accounts != 2 || st.Added != 0 || st.Other != 0 || st.Running {
		t.Errorf("status before: %+v", st)
	}
	res, err := s.add()
	if err != nil || res.Result != "added" || res.Accounts != 2 {
		t.Fatalf("add: %+v %v", res, err)
	}

	got, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	// The file as it was, the new entry added at the end of the list: every other byte the same
	head := fixture[:len(fixture)-2]
	if !bytes.HasPrefix(got, head) || !bytes.HasSuffix(got, []byte{0x08, 0x08}) {
		t.Fatalf("the old entries changed:\n% x\n% x", got[:min(len(got), 64)], head[:64])
	}
	added, err := parseVDF(append(append([]byte{}, got[len(head):len(got)-2]...), 0x08))
	if err != nil || len(added.Fields) != 1 {
		t.Fatalf("what was added: %v %+v", err, added)
	}
	entry := added.Fields[0]
	if string(entry.Key) != "4" || entry.Type != vdfMap {
		t.Errorf("the new entry's key %q", entry.Key)
	}
	wantID := steamAppID(`"`+linuxExe+`"`, "LibreCorsa")
	if id, _ := field(entry.Fields, "appid").u32(); id != wantID {
		t.Errorf("appid %d, want %d", id, wantID)
	}
	keys := []string{}
	for _, f := range entry.Fields {
		keys = append(keys, string(f.Key))
	}
	if want := []string{"appid", "AppName", "Exe", "StartDir", "icon", "ShortcutPath", "LaunchOptions", "IsHidden", "AllowDesktopConfig", "AllowOverlay", "OpenVR", "Devkit", "DevkitGameID", "DevkitOverrideAppID", "LastPlayTime", "FlatpakAppID", "tags"}; !slices.Equal(keys, want) {
		t.Errorf("fields %q", keys)
	}
	for k, want := range map[string]string{
		"AppName":       "LibreCorsa",
		"Exe":           `"/home/p/Games/LibreCorsa/librecorsa"`,
		"StartDir":      `"/home/p/Games/LibreCorsa/"`,
		"icon":          filepath.Join(s.artDir, "librecorsa-icon-512.png"),
		"LaunchOptions": "",
	} {
		if got := field(entry.Fields, k).str(); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	if v, _ := field(entry.Fields, "AllowOverlay").u32(); v != 1 {
		t.Error("AllowOverlay off")
	}
	// The old file is kept beside it, and keeps its permissions
	if b, _ := os.ReadFile(file + steamBackupSuffix); !bytes.Equal(b, fixture) {
		t.Error("the backup isn't the old file")
	}
	if info, _ := os.Stat(file); info.Mode().Perm() != 0o600 {
		t.Errorf("the file's mode is now %v", info.Mode().Perm())
	}
	// The account with no shortcuts yet gets a file of its own, with no backup
	other := shortcutsFile(root, "67890")
	_, sc := readVDF(t, other)
	if sc == nil || len(sc.Fields) != 1 || string(sc.Fields[0].Key) != "0" {
		t.Errorf("the new account's shortcuts: %+v", sc)
	}
	if _, err := os.Stat(other + steamBackupSuffix); !errors.Is(err, os.ErrNotExist) {
		t.Error("a backup of a file that wasn't there")
	}
	// The art, by the id, in both accounts; nothing in account 0
	id := strconv.FormatUint(uint64(wantID), 10)
	for _, a := range []string{"12345", "67890"} {
		grid := filepath.Join(root, "userdata", a, "config", "grid")
		for _, art := range steamGridArt {
			if b, err := os.ReadFile(filepath.Join(grid, id+art.slot+art.ext)); err != nil || string(b) != "art:"+art.file {
				t.Errorf("%s: %s%s%s: %q %v", a, id, art.slot, art.ext, b, err)
			}
		}
		if b, err := os.ReadFile(filepath.Join(grid, id+".json")); err != nil || !strings.Contains(string(b), `"pinnedPosition": "BottomLeft"`) {
			t.Errorf("%s: the logo's position: %q %v", a, b, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "userdata", "0", "config", "shortcuts.vdf")); err == nil {
		t.Error("wrote into userdata/0, which is no account")
	}
	if st := s.status(); st.Added != 2 || st.Other != 0 {
		t.Errorf("status after: %+v", st)
	}

	// Again: the same entry, brought up to date, never a second one
	res, err = s.add()
	if err != nil || res.Result != "updated" {
		t.Fatalf("again: %+v %v", res, err)
	}
	again, _ := os.ReadFile(file)
	if !bytes.Equal(again, got) {
		t.Error("adding again changed the file")
	}
}

// A LibreCorsa entry of another copy (moved, or added by hand) is brought to this one: its id, the player's launch
// options and every other field stay, and its art is replaced
func TestSteamUpdatesAnEntryOfAnotherCopy(t *testing.T) {
	s, root := testSteam(t, "linux", linuxExe)
	const oldID = 0x81111111
	v := &vdfBytes{}
	v.open("shortcuts")
	steamEntry(v, "0", 0x8A11C0DE, "Discord", `"/usr/share/discord/Discord"`, `"/usr/share/discord/"`)
	steamEntry(v, "1", oldID, "LibreCorsa", `"/old/place/LibreCorsa/librecorsa"`, `"/old/place/LibreCorsa/"`)
	v.end().end()
	file := shortcutsFile(root, "12345")
	writeFiles(t, filepath.Dir(file), map[string]string{"shortcuts.vdf": v.String()})
	grid := filepath.Join(root, "userdata", "12345", "config", "grid")
	id := strconv.FormatUint(oldID, 10)
	writeFiles(t, grid, map[string]string{
		id + "p.png":      "the player's own cover",
		id + "_hero.webp": "the player's own background",
		id + ".json":      "the player's own logo position",
		"2886779102p.png": "another game's cover",
	})
	if st := s.status(); st.Added != 0 || st.Other != 1 {
		t.Errorf("status: %+v", st)
	}
	if _, err := s.add(); err != nil {
		t.Fatal(err)
	}
	_, sc := readVDF(t, file)
	if len(sc.Fields) != 2 {
		t.Fatalf("%d entries: a second LibreCorsa was added", len(sc.Fields))
	}
	// The other entry is as it was
	var before bytes.Buffer
	writeVDFFields(&before, []*vdfNode{sc.Fields[0]})
	orig, _ := parseVDF([]byte(v.String()))
	var want bytes.Buffer
	writeVDFFields(&want, []*vdfNode{field(orig.Fields, "shortcuts").Fields[0]})
	if !bytes.Equal(before.Bytes(), want.Bytes()) {
		t.Error("the other entry changed")
	}
	e := sc.Fields[1].Fields
	if got, _ := field(e, "appid").u32(); got != oldID {
		t.Errorf("the entry's id changed to %d", got)
	}
	for k, want := range map[string]string{"Exe": `"` + linuxExe + `"`, "StartDir": `"/home/p/Games/LibreCorsa/"`, "LaunchOptions": "--fast", "AppName": "LibreCorsa"} {
		if got := field(e, k).str(); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	if last, _ := field(e, "LastPlayTime").u32(); last != 1732000000 {
		t.Error("LastPlayTime changed")
	}
	if tags := field(e, "tags"); tags == nil || len(tags.Fields) != 2 {
		t.Error("the tags went")
	}
	// The art is LibreCorsa's again; the player's pictures in those slots went, another game's and the logo position stay
	if b, _ := os.ReadFile(filepath.Join(grid, id+"p.jpg")); string(b) != "art:librecorsa-cover-600x900.jpg" {
		t.Errorf("cover %q", b)
	}
	for _, gone := range []string{id + "p.png", id + "_hero.webp"} {
		if _, err := os.Stat(filepath.Join(grid, gone)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s is still there, and Steam may show it instead", gone)
		}
	}
	for name, want := range map[string]string{id + ".json": "the player's own logo position", "2886779102p.png": "another game's cover"} {
		if b, _ := os.ReadFile(filepath.Join(grid, name)); string(b) != want {
			t.Errorf("%s: %q", name, b)
		}
	}
	// This account's entry and the other account's new one
	if st := s.status(); st.Added != 2 || st.Other != 0 {
		t.Errorf("status after: %+v", st)
	}
}

func TestSteamRefusesWhileRunning(t *testing.T) {
	s, root := testSteam(t, "linux", linuxExe)
	fixture := shortcutsFixture()
	file := shortcutsFile(root, "12345")
	writeFiles(t, filepath.Dir(file), map[string]string{"shortcuts.vdf": string(fixture)})
	s.running = func() (bool, error) { return true, nil }
	if st := s.status(); !st.Running {
		t.Errorf("status: %+v", st)
	}
	if _, err := s.add(); !errors.Is(err, errSteamRunning) {
		t.Fatalf("add while Steam runs: %v", err)
	}
	if b, _ := os.ReadFile(file); !bytes.Equal(b, fixture) {
		t.Error("the file changed")
	}
	for _, p := range []string{file + steamBackupSuffix, filepath.Join(filepath.Dir(file), "grid"), shortcutsFile(root, "67890")} {
		if _, err := os.Stat(p); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s was written", p)
		}
	}
	// Not knowing is not writing either
	s.running = func() (bool, error) { return false, errors.New("ps failed") }
	if _, err := s.add(); err == nil {
		t.Error("wrote without knowing whether Steam runs")
	}
}

func TestSteamLeavesAFileItCantRead(t *testing.T) {
	s, root := testSteam(t, "linux", linuxExe)
	broken := shortcutsFixture()[:50]
	file := shortcutsFile(root, "12345")
	writeFiles(t, filepath.Dir(file), map[string]string{"shortcuts.vdf": string(broken)})
	if st := s.status(); st.Problem == "" {
		t.Errorf("status: %+v", st)
	}
	_, err := s.add()
	if err == nil || !strings.Contains(err.Error(), "12345") {
		t.Fatalf("add: %v", err)
	}
	if b, _ := os.ReadFile(file); !bytes.Equal(b, broken) {
		t.Error("a file it can't read was written over")
	}
	// The other account still gets the game
	if _, sc := readVDF(t, shortcutsFile(root, "67890")); len(sc.Fields) != 1 {
		t.Error("the other account didn't get the game")
	}
}

func TestSteamNotFoundOrNotAvailable(t *testing.T) {
	s, _ := testSteam(t, "linux", linuxExe)
	s.getenv = func(k string) string { return map[string]string{steamDirEnv: t.TempDir()}[k] }
	if st := s.status(); st.Found {
		t.Errorf("found Steam in an empty folder: %+v", st)
	}
	if _, err := s.add(); !errors.Is(err, errSteamNotFound) {
		t.Errorf("add with no Steam: %v", err)
	}
	if s := newSteam("linux", linuxExe, "", true); s.reason != steamReasonDev {
		t.Errorf("a clone: %q", s.reason)
	}
	if s := newSteam("darwin", "/private/var/folders/x/T/AppTranslocation/ABC/d/LibreCorsa.app/Contents/MacOS/librecorsa", "", false); s.reason != steamReasonTranslocated {
		t.Errorf("a translocated app: %q", s.reason)
	}
	if s := newSteam("linux", "", "", false); s.reason == "" {
		t.Error("no path to add")
	}
	s.reason = steamReasonDev
	if st := s.status(); st.Available || st.Reason != "dev" {
		t.Errorf("status of a clone: %+v", st)
	}
	if _, err := s.add(); !errors.Is(err, errSteamUnavailable) {
		t.Errorf("a clone added itself: %v", err)
	}
}

func TestSteamWindowsEntry(t *testing.T) {
	exe := `C:\Games\LibreCorsa\LibreCorsa.exe`
	s, root := testSteam(t, "windows", exe)
	// One the player added by hand, the path cased otherwise: it is this launcher's
	v := &vdfBytes{}
	v.open("shortcuts").open("0").i32("appid", 0x85555555).str("AppName", "LibreCorsa Racing").
		str("Exe", `"c:\games\librecorsa\librecorsa.exe"`).str("StartDir", `"c:\games\librecorsa\"`).end().end().end()
	file := shortcutsFile(root, "12345")
	writeFiles(t, filepath.Dir(file), map[string]string{"shortcuts.vdf": v.String()})
	if st := s.status(); st.Added != 1 {
		t.Errorf("status: %+v", st)
	}
	if _, err := s.add(); err != nil {
		t.Fatal(err)
	}
	_, sc := readVDF(t, file)
	e := sc.Fields[0].Fields
	if field(e, "Exe").str() != `"C:\Games\LibreCorsa\LibreCorsa.exe"` || field(e, "StartDir").str() != `"C:\Games\LibreCorsa\"` ||
		field(e, "AppName").str() != "LibreCorsa Racing" || field(e, "icon").str() != filepath.Join(s.artDir, "librecorsa-icon.ico") {
		t.Errorf("entry: %q %q %q %q", field(e, "Exe").str(), field(e, "StartDir").str(), field(e, "AppName").str(), field(e, "icon").str())
	}
	// The other account's new entry: the id from the quoted path
	_, sc = readVDF(t, shortcutsFile(root, "67890"))
	if id, _ := field(sc.Fields[0].Fields, "appid").u32(); id != steamAppID(`"`+exe+`"`, "LibreCorsa") {
		t.Errorf("appid %d", id)
	}
}

// The Flatpak's Steam runs the launcher on the host, through flatpak-spawn
func TestSteamFlatpakEntry(t *testing.T) {
	s, _ := testSteam(t, "linux", linuxExe)
	root := filepath.Join(s.home, ".var", "app", "com.valvesoftware.Steam", ".steam", "steam")
	if err := os.MkdirAll(filepath.Join(root, "userdata", "12345", "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	s.getenv = func(string) string { return "" }
	if got := s.findRoot(); got != root {
		t.Fatalf("root %q", got)
	}
	if _, err := s.add(); err != nil {
		t.Fatal(err)
	}
	_, sc := readVDF(t, shortcutsFile(root, "12345"))
	e := sc.Fields[0]
	if field(e.Fields, "Exe").str() != "flatpak-spawn" || field(e.Fields, "LaunchOptions").str() != `--host "`+linuxExe+`"` {
		t.Errorf("entry: %q %q", field(e.Fields, "Exe").str(), field(e.Fields, "LaunchOptions").str())
	}
	if !s.runsLauncher(e.Fields) {
		t.Error("the entry doesn't count as this launcher's")
	}
	// The player's own options after the path stay through an update; an older copy's path goes
	e.Fields = setString(e.Fields, "LaunchOptions", `--host "/old/librecorsa" --fullscreen`)
	s.updateEntry(e, s.target(root))
	if got := field(e.Fields, "LaunchOptions").str(); got != `--host "`+linuxExe+`" --fullscreen` {
		t.Errorf("options after an update: %q", got)
	}
}

func TestNextShortcutKey(t *testing.T) {
	m := &vdfNode{Type: vdfMap}
	if got := nextShortcutKey(m); got != "0" {
		t.Errorf("first %q", got)
	}
	m.Fields = []*vdfNode{{Key: []byte("0")}, {Key: []byte("7")}, {Key: []byte("x")}}
	if got := nextShortcutKey(m); got != "8" {
		t.Errorf("after 7: %q", got)
	}
}
