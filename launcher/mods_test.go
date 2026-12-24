package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The vector from src/lib/mods/mod-manifest.ts packageHash: mod.json = `{"a":1}`, ring/track.glb = `glb-bytes`
const (
	vectorModJSON  = "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862"
	vectorTrackGLB = "73b18949c3b005215fc7c63efc8c29d5b31ce0760ca9a2f60396cc41b12e970f"
	vectorPackage  = "0a87214af104da9524508e9dd80ac73d8479d7ce1ef462857e6bda7d202aaa4a"
)

type index struct {
	Format   int          `json:"format"`
	Packages []indexEntry `json:"packages"`
}

func readIndex(t *testing.T, s http.Handler) index {
	t.Helper()
	w := get(s, "/mods/_index.json")
	if w.Code != http.StatusOK {
		t.Fatalf("_index.json: %d", w.Code)
	}
	var idx index
	if err := json.Unmarshal(w.Body.Bytes(), &idx); err != nil {
		t.Fatal(err)
	}
	return idx
}

func TestHashPackageVector(t *testing.T) {
	got := hashPackage(map[string]string{"ring/track.glb": vectorTrackGLB, "mod.json": vectorModJSON})
	if got != vectorPackage {
		t.Errorf("hashPackage = %s, want %s", got, vectorPackage)
	}
}

// settled waits for the hashing the server starts by itself to finish, so a test that then changes the package's files
// doesn't race a hash read from them before or after the change
func settled(s *server) { s.mods.wg.Wait() }

func TestModsIndexVector(t *testing.T) {
	s, base := fixture(t)
	settled(s)
	// Junk an archiver or file manager leaves is not part of the package
	writeFiles(t, filepath.Join(base, "mods", "acme.ring"), map[string]string{
		".DS_Store":           "finder",
		"ring/.DS_Store":      "finder",
		"ring/Thumbs.db":      "explorer",
		"__MACOSX/._mod.json": "fork",
	})
	idx := readIndex(t, s)
	if idx.Format != 1 || len(idx.Packages) != 1 {
		t.Fatalf("index = %+v", idx)
	}
	if p := idx.Packages[0]; p.ID != "acme.ring" || p.Hash != vectorPackage {
		t.Errorf("package = %+v, want acme.ring %s", p, vectorPackage)
	}
}

func TestModsInvalidFoldersIgnored(t *testing.T) {
	s, base := fixture(t)
	writeFiles(t, filepath.Join(base, "mods"), map[string]string{
		"Acme.Caps/mod.json":                            "{}",
		"nodot/mod.json":                                "{}",
		"acme.nomod/track.glb":                          "x",
		"acme.toolongnamexxxxxxxxxxxxxxxxxxxx/mod.json": "{}",
		"-acme.ring/mod.json":                           "{}",
		"README.txt":                                    "drop packages here",
		"acme.file":                                     "a file, not a folder",
		"acme.dirmod/mod.json/x":                        "mod.json is a folder",
	})
	idx := readIndex(t, s)
	if len(idx.Packages) != 1 || idx.Packages[0].ID != "acme.ring" {
		t.Errorf("index = %+v, want only acme.ring", idx)
	}
	for _, p := range []string{"/mods/nodot/mod.json", "/mods/Acme.Caps/mod.json", "/mods/acme.nomod/track.glb", "/mods/README.txt", "/mods/acme.ring", "/mods/acme.ring/", "/mods/acme.ring/missing.glb"} {
		if w := get(s, p); w.Code != http.StatusNotFound {
			t.Errorf("%s: got %d, want 404", p, w.Code)
		}
	}
	if w := get(s, "/mods/acme.ring/ring/track.glb"); w.Code != http.StatusOK || w.Body.String() != "glb-bytes" {
		t.Errorf("track.glb: got %d %q", w.Code, w.Body.String())
	}
}

func TestModsHashCache(t *testing.T) {
	s, base := fixture(t)
	settled(s)
	track := filepath.Join(base, "mods", "acme.ring", "ring", "track.glb")
	info, err := os.Stat(track)
	if err != nil {
		t.Fatal(err)
	}
	if h, _ := s.mods.packageHash("acme.ring"); h != vectorPackage {
		t.Fatalf("hash = %s", h)
	}

	// Same size and time: the kept hash is used, without reading the files
	writeFiles(t, filepath.Dir(track), map[string]string{"track.glb": "GLB-BYTES"})
	if err := os.Chtimes(track, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if h, _ := s.mods.packageHash("acme.ring"); h != vectorPackage {
		t.Errorf("cached hash = %s, want the kept %s", h, vectorPackage)
	}

	// A newer time: hashed again
	later := info.ModTime().Add(time.Minute)
	if err := os.Chtimes(track, later, later); err != nil {
		t.Fatal(err)
	}
	if h, _ := s.mods.packageHash("acme.ring"); h == vectorPackage {
		t.Error("hash unchanged after the file changed")
	}

	// A new file: hashed again
	writeFiles(t, filepath.Dir(track), map[string]string{"track.glb": "glb-bytes"})
	if h, _ := s.mods.packageHash("acme.ring"); h != vectorPackage {
		t.Errorf("hash after restoring = %s, want %s", h, vectorPackage)
	}
	writeFiles(t, filepath.Dir(track), map[string]string{"extra.json": "{}"})
	if h, _ := s.mods.packageHash("acme.ring"); h == vectorPackage {
		t.Error("hash unchanged after a file was added")
	}
	if err := os.Remove(filepath.Join(filepath.Dir(track), "extra.json")); err != nil {
		t.Fatal(err)
	}

	// The same size and an older time (a zip unpacked over it keeps the archive's times): hashed again
	modJSON := filepath.Join(base, "mods", "acme.ring", "mod.json")
	before, _ := s.mods.packageHash("acme.ring")
	writeFiles(t, filepath.Dir(modJSON), map[string]string{"mod.json": `{"b":2}`})
	earlier := info.ModTime().Add(-time.Hour)
	if err := os.Chtimes(modJSON, earlier, earlier); err != nil {
		t.Fatal(err)
	}
	if h, _ := s.mods.packageHash("acme.ring"); h == before {
		t.Error("hash unchanged after a same-size edit with an older time")
	}
}

// A folder is a package only by a mod.json of its own: one linked from another package lists nothing serveFile serves
func TestModsLinkedManifestIgnored(t *testing.T) {
	s, base := fixture(t)
	mods := filepath.Join(base, "mods")
	if err := os.MkdirAll(filepath.Join(mods, "evil.link"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(mods, "acme.ring", "mod.json"), filepath.Join(mods, "evil.link", "mod.json")); err != nil {
		t.Skip("no symbolic links here:", err)
	}
	idx := readIndex(t, s)
	if len(idx.Packages) != 1 || idx.Packages[0].ID != "acme.ring" {
		t.Errorf("index = %+v, want only acme.ring", idx)
	}
}

func TestIsSafeModPath(t *testing.T) {
	for _, p := range []string{"mod.json", "ring/track.glb", "a/b/c.ktx2"} {
		if !isSafeModPath(p) {
			t.Errorf("isSafeModPath(%q) = false", p)
		}
	}
	for _, p := range []string{"", "/mod.json", "../x", "a/../b", "./a", "a//b", "a\\b", "c:x", "a?b", "a#b", "a\x00b", "a\x7fb", string(make([]byte, 241))} {
		if isSafeModPath(p) {
			t.Errorf("isSafeModPath(%q) = true", p)
		}
	}
}

func TestIsArchiveJunk(t *testing.T) {
	for _, p := range []string{".DS_Store", "a/.DS_Store", "Thumbs.db", "a/thumbs.DB", "__MACOSX/._x", "a/__MACOSX/x"} {
		if !isArchiveJunk(p) {
			t.Errorf("isArchiveJunk(%q) = false", p)
		}
	}
	for _, p := range []string{"mod.json", "a/__MACOSXy/x", "a.DS_Store", "Thumbs.dbx"} {
		if isArchiveJunk(p) {
			t.Errorf("isArchiveJunk(%q) = true", p)
		}
	}
}

// A package's files are served only as the types a package may carry, never as something that runs on the game's
// origin, and sandboxed even then
func TestModsServeOnlyPackageFileTypes(t *testing.T) {
	s, base := fixture(t)
	writeFiles(t, filepath.Join(base, "mods", "acme.ring"), map[string]string{
		"page.html":   "<script>alert(1)</script>",
		"image.svg":   "<svg onload=alert(1)></svg>",
		"noextension": "<script>alert(1)</script>",
		"code.js":     "alert(1)",
		"notes.md":    "# notes",
	})
	for _, p := range []string{"/mods/acme.ring/page.html", "/mods/acme.ring/image.svg", "/mods/acme.ring/noextension", "/mods/acme.ring/code.js"} {
		if w := get(s, p); w.Code != http.StatusNotFound {
			t.Errorf("%s: got %d, want 404", p, w.Code)
		}
	}
	w := get(s, "/mods/acme.ring/ring/track.glb")
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "model/gltf-binary" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Errorf("track.glb: %d, type %q, CSP %q", w.Code, w.Header().Get("Content-Type"), w.Header().Get("Content-Security-Policy"))
	}
	if w := get(s, "/mods/acme.ring/notes.md"); w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/markdown") {
		t.Errorf("notes.md: %d %q", w.Code, w.Header().Get("Content-Type"))
	}
}

func readModsIndex(t *testing.T, m *modsFolder) index {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/mods/_index.json", nil)
	w := httptest.NewRecorder()
	m.serveIndex(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("_index.json: %d", w.Code)
	}
	var idx index
	if err := json.Unmarshal(w.Body.Bytes(), &idx); err != nil {
		t.Fatal(err)
	}
	return idx
}

func TestModsPersistentHashCacheRepeatLaunch(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	cfgDir := filepath.Join(base, "config")
	cachePath := modHashesCachePath(cfgDir)
	writeFiles(t, modsDir, map[string]string{
		"acme.ring/mod.json":       `{"a":1}`,
		"acme.ring/ring/track.glb": "glb-bytes",
	})

	// First launch: computes hash and persists cache in launcher config folder, never in mods folder
	m1, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	m1.startWarm()
	idx1 := readModsIndex(t, m1)
	if len(idx1.Packages) != 1 || idx1.Packages[0].Hash != vectorPackage {
		t.Fatalf("first launch index = %+v, want %s", idx1, vectorPackage)
	}
	if err := m1.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(cachePath); err != nil {
		t.Fatalf("expected disk hash cache at %s: %v", cachePath, err)
	}
	if entries, err := os.ReadDir(modsDir); err != nil || len(entries) != 1 || entries[0].Name() != "acme.ring" {
		t.Fatalf("mods folder was modified: %v %v", entries, err)
	}

	// Second launch: unchanged packages answer /mods/_index.json without invoking hashFile
	m2, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	defer m2.Close()
	var hashCalls atomic.Int32
	m2.hashFileFn = func(pkg *os.Root, name string) (string, error) {
		hashCalls.Add(1)
		return hashFile(pkg, name)
	}
	m2.startWarm()
	idx2 := readModsIndex(t, m2)
	if len(idx2.Packages) != 1 || idx2.Packages[0].Hash != vectorPackage {
		t.Fatalf("second launch index = %+v, want %s", idx2, vectorPackage)
	}
	if err := m2.Close(); err != nil {
		t.Fatal(err)
	}
	if n := hashCalls.Load(); n != 0 {
		t.Errorf("hashFile called %d times on unchanged repeat launch, want 0", n)
	}
}

func TestModsPersistentHashCacheInvalidationAndPruning(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	cachePath := filepath.Join(base, "config", modHashesCacheFile)
	writeFiles(t, modsDir, map[string]string{
		"acme.ring/mod.json":       `{"a":1}`,
		"acme.ring/ring/track.glb": "glb-bytes",
		"acme.old/mod.json":        `{"a":2}`,
	})

	m1, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	idx1 := readModsIndex(t, m1)
	if len(idx1.Packages) != 2 {
		t.Fatalf("initial packages = %+v", idx1)
	}
	m1.Close()

	// Remove acme.old and add a file to acme.ring
	if err := os.RemoveAll(filepath.Join(modsDir, "acme.old")); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, filepath.Join(modsDir, "acme.ring"), map[string]string{"extra.txt": "added"})

	m2, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	idx2 := readModsIndex(t, m2)
	if len(idx2.Packages) != 1 || idx2.Packages[0].ID != "acme.ring" {
		t.Fatalf("after edit/removal index = %+v", idx2)
	}
	if idx2.Packages[0].Hash == "" || idx2.Packages[0].Hash == vectorPackage {
		t.Errorf("expected fresh hash after adding file, got %q", idx2.Packages[0].Hash)
	}
	m2.Close()

	// Verify removed package was pruned from the persisted cache file
	b, err := os.ReadFile(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	var dc diskHashCache
	if err := json.Unmarshal(b, &dc); err != nil {
		t.Fatal(err)
	}
	if _, exists := dc.Packages["acme.old"]; exists {
		t.Errorf("removed package acme.old still present in disk cache: %+v", dc.Packages)
	}
	if dc.Packages["acme.ring"].Hash != idx2.Packages[0].Hash {
		t.Errorf("persisted hash = %q, want %q", dc.Packages["acme.ring"].Hash, idx2.Packages[0].Hash)
	}
}

func TestModsCorruptAndDeletedDiskCacheRecovery(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	cachePath := filepath.Join(base, "config", modHashesCacheFile)
	writeFiles(t, modsDir, map[string]string{
		"acme.ring/mod.json":       `{"a":1}`,
		"acme.ring/ring/track.glb": "glb-bytes",
	})

	cases := []struct {
		name    string
		prepare func()
	}{
		{"corrupt json", func() {
			os.MkdirAll(filepath.Dir(cachePath), 0o755)
			os.WriteFile(cachePath, []byte("{corrupt"), 0o644)
		}},
		{"unsupported format", func() {
			os.MkdirAll(filepath.Dir(cachePath), 0o755)
			os.WriteFile(cachePath, []byte(`{"format":99,"packages":{"acme.ring":{"stamp":"bad","hash":"bad"}}}`), 0o644)
		}},
		{"deleted cache", func() {
			os.Remove(cachePath)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.prepare()
			m, err := openModsFolder(modsDir, cachePath)
			if err != nil {
				t.Fatalf("openModsFolder failed: %v", err)
			}
			idx := readModsIndex(t, m)
			if len(idx.Packages) != 1 || idx.Packages[0].Hash != vectorPackage {
				t.Errorf("index = %+v, want %s", idx, vectorPackage)
			}
			m.Close()
		})
	}
}

func TestModsServeIndexWaitBudgetAndBackgroundCompletion(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	cachePath := filepath.Join(base, "config", modHashesCacheFile)
	writeFiles(t, modsDir, map[string]string{
		"acme.ring/mod.json":       `{"a":1}`,
		"acme.ring/ring/track.glb": "glb-bytes",
	})

	m, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()

	release := make(chan struct{})
	m.indexWaitBudget = 50 * time.Millisecond
	m.hashFileFn = func(pkg *os.Root, name string) (string, error) {
		select {
		case <-release:
		case <-m.ctx.Done():
			return "", m.ctx.Err()
		}
		return hashFile(pkg, name)
	}
	m.startWarm()

	started := time.Now()
	idx1 := readModsIndex(t, m)
	elapsed := time.Since(started)
	if elapsed >= 1500*time.Millisecond {
		t.Errorf("serveIndex took %v, want < 1500ms", elapsed)
	}
	if len(idx1.Packages) != 1 || idx1.Packages[0].ID != "acme.ring" || idx1.Packages[0].Hash != "" {
		t.Fatalf("while warming, index = %+v, want acme.ring without hash", idx1)
	}

	// Allow background hashing to finish, then verify next /mods/_index.json includes the hash
	close(release)
	deadline := time.Now().Add(2 * time.Second)
	for {
		idx2 := readModsIndex(t, m)
		if len(idx2.Packages) == 1 && idx2.Packages[0].Hash == vectorPackage {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for background hash; last index = %+v", idx2)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// The game waits a second and a half for the list and starts with no mods when it doesn't come: folders slow to look
// through (hundreds of packages, a disk busy converting another) leave packages without a hash, never without the list
func TestModsServeIndexListsPackagesWhoseFoldersAreSlow(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	files := map[string]string{}
	for i := range 40 {
		files[fmt.Sprintf("acme.p%d/mod.json", i)] = `{"a":1}`
	}
	writeFiles(t, modsDir, files)
	m, err := openModsFolder(modsDir, filepath.Join(base, "config", modHashesCacheFile))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()

	release := make(chan struct{})
	var active, most, walks atomic.Int32
	m.listFn = func(id string) ([]string, treeStamp, error) {
		walks.Add(1)
		cur := active.Add(1)
		defer active.Add(-1)
		for prev := most.Load(); cur > prev && !most.CompareAndSwap(prev, cur); prev = most.Load() {
		}
		select {
		case <-release:
		case <-m.ctx.Done():
		}
		return m.listPackageByID(id)
	}
	started := time.Now()
	idx := readModsIndex(t, m)
	if took := time.Since(started); took >= 1400*time.Millisecond {
		t.Errorf("the list took %v, longer than the game waits", took)
	}
	if len(idx.Packages) != 40 {
		t.Fatalf("%d packages listed, want all 40", len(idx.Packages))
	}
	if n := most.Load(); n > listWorkers {
		t.Errorf("%d folders looked through at once, want at most %d", n, listWorkers)
	}
	// Asked again meanwhile, it waits for the same walks rather than starting them over
	readModsIndex(t, m)
	if n := walks.Load(); n > listWorkers {
		t.Errorf("%d walks started, want the first %d still", n, listWorkers)
	}
	// Once the disk is free, the same list has every hash
	close(release)
	deadline := time.Now().Add(5 * time.Second)
	for {
		idx = readModsIndex(t, m)
		hashed := 0
		for _, p := range idx.Packages {
			if isHexSHA256(p.Hash) {
				hashed++
			}
		}
		if hashed == 40 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d of the 40 packages have a hash", hashed)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestModsBackgroundHashWorkerCap(t *testing.T) {
	base := t.TempDir()
	modsDir := filepath.Join(base, "mods")
	cachePath := filepath.Join(base, "config", modHashesCacheFile)
	files := map[string]string{}
	for _, id := range []string{"acme.p1", "acme.p2", "acme.p3", "acme.p4", "acme.p5", "acme.p6"} {
		files[id+"/mod.json"] = `{"a":1}`
		files[id+"/data.bin"] = id
	}
	writeFiles(t, modsDir, files)

	m, err := openModsFolder(modsDir, cachePath)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()

	const workerCap = 2
	m.maxWorkers = workerCap
	m.indexWaitBudget = 2 * time.Second
	var active, maxObserved atomic.Int32
	m.hashFileFn = func(pkg *os.Root, name string) (string, error) {
		cur := active.Add(1)
		for {
			prev := maxObserved.Load()
			if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
		active.Add(-1)
		return hashFile(pkg, name)
	}
	m.startWarm()

	idx := readModsIndex(t, m)
	if len(idx.Packages) != 6 {
		t.Fatalf("packages = %d, want 6", len(idx.Packages))
	}
	for _, p := range idx.Packages {
		if !isHexSHA256(p.Hash) {
			t.Errorf("package %s hash = %q, want valid SHA-256", p.ID, p.Hash)
		}
	}
	if obs := maxObserved.Load(); obs > workerCap {
		t.Errorf("max concurrent hashFile calls = %d, want <= %d", obs, workerCap)
	}
}
