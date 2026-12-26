package main

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/librecorsa/librecorsa/launcher/internal/release"
)

// Every other test runs as a release: nothing a test build does may show in one
func TestReleaseEdition(t *testing.T) {
	want := edition{folder: "LibreCorsa", port: 47826, ffbPort: 18500}
	if testBuild != "" || thisEdition != want || editionOf("") != want {
		t.Fatalf("this build: %+v (testBuild %q), want the release's %+v", thisEdition, testBuild, want)
	}
	if appFolderName != "LibreCorsa" || dataFolderAltName != "LibreCorsa Data" || ffbPort != 18500 || versionName() != version {
		t.Errorf("a release's names: %q, %q, %d, %q", appFolderName, dataFolderAltName, ffbPort, versionName())
	}
	m, err := newMirror(defaultSite, nil, false)
	if err != nil || m.exportFirst {
		t.Errorf("a release's mirror asks the site first: exportFirst %v, %v", m.exportFirst, err)
	}
}

func TestTestEditionIsApart(t *testing.T) {
	a, b := editionOf(""), editionOf("1")
	if !b.test || a.folder == b.folder || a.port == b.port || a.ffbPort == b.ffbPort || b.port == a.ffbPort {
		t.Errorf("the test build shares something with the release: %+v and %+v", b, a)
	}
}

// The page in a test build looks for the bridge on the test build's port, and a release's page on the release's
func TestPageKnowsTheTestBuildsPort(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "src", "lib", "test-build.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if want := "TEST_BUILD ? 18600 : 18500"; !strings.Contains(string(src), want) || testEdition.ffbPort != 18600 || releaseEdition.ffbPort != 18500 {
		t.Errorf("src/lib/test-build.ts doesn't say %q, or the launcher's ports are others (%d, %d)", want, testEdition.ffbPort, releaseEdition.ffbPort)
	}
}

func TestCheckApart(t *testing.T) {
	base := t.TempDir()
	cfg, docs, moved := filepath.Join(base, "config", "LibreCorsa"), filepath.Join(base, "Documents", "LibreCorsa"), filepath.Join(base, "big", "LibreCorsa")
	for _, d := range []string{cfg, docs, moved} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	installed := []string{cfg, docs, moved}
	own := []string{filepath.Join(base, "config", "LibreCorsa Test"), filepath.Join(base, "Documents", "LibreCorsa Test", "mods"), filepath.Join(base, "big", "LibreCorsa Test"), ""}
	if err := checkApart(own, installed); err != nil {
		t.Errorf("its own folders refused: %v", err)
	}
	refused := map[string]string{
		"the saves":            cfg,
		"inside them":          filepath.Join(cfg, "browser"),
		"the mods":             filepath.Join(docs, "mods"),
		"the moved data":       moved,
		"a folder around them": filepath.Join(base, "Documents"),
		"not made yet":         filepath.Join(docs, "import", "new"),
	}
	link := filepath.Join(base, "link")
	if err := os.Symlink(docs, link); err == nil {
		refused["a link to them"] = link
	} else if runtime.GOOS != "windows" {
		t.Fatal(err)
	}
	for what, d := range refused {
		if err := checkApart([]string{own[0], d}, installed); err == nil || !strings.Contains(err.Error(), d) {
			t.Errorf("%s (%s): %v, want it refused by name", what, d, err)
		}
	}
}

// The data folder picked in the installed one's settings is known, and a move of the test build's data into any of its
// folders is refused by the check the settings make
func TestDataNeverMovesIntoTheInstalledOnes(t *testing.T) {
	base := t.TempDir()
	drive := filepath.Join(base, "drive")
	installedData, own := filepath.Join(drive, "LibreCorsa"), filepath.Join(base, "config", "LibreCorsa Test")
	for _, d := range []string{filepath.Join(installedData, "browser"), own} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	pl := dataPlace{cfg: own, defaultRoot: own, current: own, owned: []string{partBrowser}, forbidden: []string{installedData}}
	for _, picked := range []string{installedData, filepath.Join(installedData, "browser")} {
		if c := pl.check(picked); c.CanSwitch || c.CanMove || c.Problem != "launcher" {
			t.Errorf("%s: %+v, want it refused", picked, c)
		}
	}
}

func TestInstalledFolders(t *testing.T) {
	home := t.TempDir()
	switch runtime.GOOS {
	case "windows":
		t.Setenv("LocalAppData", filepath.Join(home, "local"))
	default:
		t.Setenv("HOME", home)
		t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	}
	cfg := filepath.Join(profileRoot(runtime.GOOS, home), "LibreCorsa")
	if !isWithin(cfg, home) {
		t.Skipf("the config folder here is %s", cfg)
	}
	moved := filepath.Join(home, "big", "LibreCorsa")
	if err := writeDataChoice(cfg, dataChoice{Dir: moved}); err != nil {
		t.Fatal(err)
	}
	got := installedFolders()
	for _, want := range []string{cfg, filepath.Join(documentsDir(), "LibreCorsa"), moved} {
		if !slices.Contains(got, want) {
			t.Errorf("%s isn't among %v", want, got)
		}
	}
}

// A test build is the game in it, online: the site gives only the hosted files the export lacks
func TestExportFirst(t *testing.T) {
	site := newFakeSite(t)
	site.set("/", "live home", `"l1"`)
	site.set("/play", "live play", `"l2"`)
	site.set("/_next/static/chunks/live.js", "live script", `"l3"`)
	site.set("/build.json", `{"live":true}`, `"l4"`)
	site.set("/cars/car.glb", "live car", `"l5"`)
	site.set("/cars/other", "live page", `"l6"`)
	site.set("/cars/other/__next.other.txt", "live payload", `"l7"`)
	site.set("/cars/hosted/body.glb", "hosted car", `"h1"`)
	site.set("/tracks/ring/ring.glb", "hosted ring", `"h2"`)
	site.set("/api/config", `{"board":true}`, "")
	s, cacheDir := mirrorFixture(t, site)

	own := map[string]string{"/": "", "/play": "", "/build.json": "", "/cars/car.glb": ""}
	for p := range own {
		s.site.exportFirst = false
		s.site.offline = true
		own[p] = get(s, p).Body.String()
	}
	s.site.offline, s.site.exportFirst = false, true
	for p, body := range own {
		expect(t, get(s, p, "Sec-Fetch-Mode", "navigate"), p, 200, body)
	}
	for _, p := range []string{"/_next/static/chunks/live.js", "/cars/other", "/cars/other/__next.other.txt", "/live-only", "/cars", "/tracks/"} {
		if w := get(s, p); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "live") {
			t.Errorf("%s, which the export lacks: %d %q, want the export's 404", p, w.Code, w.Body.String())
		}
	}
	if n := len(site.requests("")); n != 0 {
		t.Fatalf("the site was asked %d times for the game's own files", n)
	}
	expect(t, get(s, "/cars/hosted/body.glb"), "a hosted car", 200, "hosted car")
	expect(t, get(s, "/tracks/ring/ring.glb"), "a hosted circuit", 200, "hosted ring")
	expect(t, get(s, "/api/config"), "/api", 200, `{"board":true}`)
	if !kept(cacheDir, "cars/hosted/body.glb") {
		t.Error("a hosted file isn't kept")
	}
	if w := get(s, "/tracks/none/none.glb"); w.Code != http.StatusNotFound {
		t.Errorf("a hosted file nobody has: %d", w.Code)
	}
	// Offline, the hosted file kept
	newRun(t, s, cacheDir, site.srv.URL, true).exportFirst = true
	expect(t, get(s, "/cars/hosted/body.glb"), "offline", 200, "hosted car")
	expect(t, get(s, "/play"), "offline", 200, own["/play"])
}

// The Steam and update parts take a test build for a build run in a clone: neither does anything there
func TestTestBuildLeavesTheComputerAlone(t *testing.T) {
	u := newUpdater(updaterConfig{version: "0.6.0-test.1", goos: "windows", goarch: "amd64", exe: "/x/LibreCorsa.exe", clone: true, dir: t.TempDir()})
	if u.enabled || u.reason != reasonDev {
		t.Errorf("updates: enabled %v, reason %q", u.enabled, u.reason)
	}
	if _, err := release.ParseVersion("0.6.0-test.1"); err != nil {
		t.Errorf("a test build's version isn't one: %v", err)
	}
	if st := newSteam("windows", "/x/LibreCorsa.exe", "", true); st.reason != steamReasonDev {
		t.Errorf("Steam: reason %q", st.reason)
	}
}
