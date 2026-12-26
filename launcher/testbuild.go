package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
)

// A test build is a copy of the desktop app to try beside the one installed: made by `launcher/build.mjs --test-build`
// (the release workflow's test_build input), never published, and never set by hand at run time, so a double click on
// its LibreCorsa.exe is enough. It differs from a release in four things:
//
//   - its own game: the export in it answers first, and the site only gives what the export lacks (mirror.go
//     `exportFirst`), where a release serves the live site's pages;
//   - its own place: another app folder in the config folder and in Documents, another port (so another origin, with
//     its own saves) and another force feedback port, so the LibreCorsa installed can run meanwhile. It refuses the
//     installed one's folders, wherever they are (installedFolders, checkApart);
//   - it leaves the computer alone: no update, no Start menu or app menu entry, no Steam shortcut;
//   - it says so, in what it prints and logs; the page in it says so too (NEXT_PUBLIC_TEST_BUILD, src/lib/test-build.ts).
//
// Everything else, laps to the online boards included, is as in a release.

// testBuild is set at build time (launcher/build.mjs --test-build: -X main.testBuild=1); "" is a release
var testBuild = ""

// edition is where a build of the launcher keeps to
type edition struct {
	// test: a test build
	test bool
	// folder is the app's folder in Documents and in the config folder
	folder string
	// port is the game's (defaultPort); ffbPort the force feedback bridge's. The page in a test build knows the second
	// (src/lib/test-build.ts)
	port, ffbPort int
}

var (
	releaseEdition = edition{folder: "LibreCorsa", port: defaultPort, ffbPort: 18500}
	testEdition    = edition{test: true, folder: "LibreCorsa Test", port: 47926, ffbPort: 18600}
)

// editionOf is the edition a build with this testBuild is
func editionOf(flag string) edition {
	if flag != "" {
		return testEdition
	}
	return releaseEdition
}

// thisEdition is this launcher's
var thisEdition = editionOf(testBuild)

// versionName is the version as people read it: a test build says it is one
func versionName() string {
	if thisEdition.test {
		return version + " (test build)"
	}
	return version
}

// installedFolders are the folders of the LibreCorsa installed on this computer: its config folder (the saves are in
// it unless the player moved them), its folder in Documents (mods, imports), and the data folder picked in it, with
// one it is about to move to. Only read, to stay out of them.
func installedFolders() []string {
	home, _ := os.UserHomeDir()
	cfg := filepath.Join(profileRoot(runtime.GOOS, home), releaseEdition.folder)
	dirs := []string{cfg, filepath.Join(documentsDir(), releaseEdition.folder)}
	if c, err := readDataChoice(cfg); err == nil {
		if c.Dir != "" {
			dirs = append(dirs, c.Dir)
		}
		if c.Pending != nil && c.Pending.Dir != "" {
			dirs = append(dirs, c.Pending.Dir)
		}
	}
	return dirs
}

// checkApart is an error when one of dirs is one of the installed folders, inside one or around one, links followed
func checkApart(dirs, installed []string) error {
	ways := func(p string) []string {
		if abs, err := filepath.Abs(p); err == nil {
			p = abs
		}
		out := []string{p}
		if real, err := filepath.EvalSymlinks(p); err == nil && !slices.Contains(out, real) {
			out = append(out, real)
		}
		return out
	}
	for _, d := range dirs {
		if d == "" {
			continue
		}
		for _, in := range installed {
			for _, a := range ways(d) {
				for _, b := range ways(in) {
					if isWithin(a, b) || isWithin(b, a) {
						return fmt.Errorf("This is a test build of LibreCorsa. It stays out of the folders of the LibreCorsa on this computer, "+
							"and %s is one of them (%s).\nPick another folder, or start it without that option.", d, in)
					}
				}
			}
		}
	}
	return nil
}
