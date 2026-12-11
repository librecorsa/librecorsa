package main

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// The answer to a start says the job runs, even when it ends at once: the panel watches the job by that answer
func TestStartAnswersRunningEvenWhenTheJobEndsAtOnce(t *testing.T) {
	js := newJobs(t.TempDir(), t.TempDir(), nil, newToolchain(t.TempDir(), "darwin", "arm64"))
	for i := range 200 {
		failed := i%2 == 1
		st, err := js.start("convert", "x", kindBlenderTrack, func(context.Context, *job) error {
			if failed {
				return errors.New("at once")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if st.State != jobRunning || st.ID != i+1 {
			t.Fatalf("start %d answered %+v", i, st)
		}
		<-js.last.done
		if end := js.status(); end.ID != st.ID || (failed && end.State != jobFailed) || (!failed && end.State != jobDone) {
			t.Fatalf("ended %+v", end)
		}
	}
}

func TestCopyImportTree(t *testing.T) {
	base := t.TempDir()
	importDir := filepath.Join(base, "import")
	writeFiles(t, importDir, map[string]string{
		"circuit/track.kn5":             "kn5",
		"circuit/ui/ui_track.json":      "{}",
		"circuit/ui/layout/outline.png": "png",
		"other/secret.txt":              secret,
	})
	os.MkdirAll(filepath.Join(importDir, "circuit", "empty"), 0o755)
	dest := t.TempDir()
	if err := copyImportTree(context.Background(), importDir, "circuit", dest); err != nil {
		t.Fatal(err)
	}
	var got []string
	filepath.WalkDir(filepath.Join(dest, "circuit"), func(p string, d fs.DirEntry, err error) error {
		rel, _ := filepath.Rel(dest, p)
		got = append(got, filepath.ToSlash(rel))
		info, _ := d.Info()
		if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
			t.Errorf("%s is %v: others may read or write it", rel, info.Mode().Perm())
		}
		return nil
	})
	want := []string{"circuit", "circuit/empty", "circuit/track.kn5", "circuit/ui", "circuit/ui/layout", "circuit/ui/layout/outline.png", "circuit/ui/ui_track.json"}
	if len(got) != len(want) {
		t.Fatalf("copied %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("copied %v, want %v", got, want)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(dest, "circuit", "ui", "layout", "outline.png")); string(b) != "png" {
		t.Errorf("copied %q", b)
	}

	// A link in it, to a file outside or inside, stops the copy
	if err := os.Symlink(filepath.Join(importDir, "other", "secret.txt"), filepath.Join(importDir, "circuit", "ui", "skin.dds")); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	dest2 := t.TempDir()
	if err := copyImportTree(context.Background(), importDir, "circuit", dest2); !errors.Is(err, errLinkInImport) {
		t.Errorf("a link: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dest2, "circuit", "ui", "skin.dds")); err == nil {
		t.Errorf("the link's file was copied: %q", b)
	}
	// And the folder itself as a link isn't opened
	os.Remove(filepath.Join(importDir, "circuit", "ui", "skin.dds"))
	os.Symlink(filepath.Join(importDir, "other"), filepath.Join(importDir, "linked"))
	if err := copyImportTree(context.Background(), importDir, "linked", t.TempDir()); err == nil {
		t.Error("a linked folder was copied")
	}
	// A stopped job stops the copy
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := copyImportTree(ctx, importDir, "circuit", t.TempDir()); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled: %v", err)
	}
}

// A credit field that isn't text is left out, never passed to the panel as something else
func TestConvertedCreditIsText(t *testing.T) {
	file := filepath.Join(t.TempDir(), "mod.json")
	os.WriteFile(file, []byte(`{"id":"a.b","name":"B","credit":{"author":"Someone","license":"CC-BY-4.0","note":{"html":"<b>x</b>"}},
		"tracks":[{"id":"t","name":"T","credit":{"author":7,"license":["x"],"note":"ok"}},{"id":"u","name":"U","credit":"nope"}],
		"cars":[{"id":"c","title":"C","credit":null}]}`), 0o644)
	p, ok := readConvertedPackage(file)
	if !ok {
		t.Fatal("not read")
	}
	if p.Credit == nil || *p.Credit != (convertedCredit{Author: "Someone", License: "CC-BY-4.0"}) {
		t.Errorf("credit %+v", p.Credit)
	}
	if len(p.Content) != 3 || p.Content[0].Credit == nil || *p.Content[0].Credit != (convertedCredit{Note: "ok"}) {
		t.Fatalf("content %+v", p.Content)
	}
	if p.Content[1].Credit != nil || p.Content[2].Credit != nil {
		t.Errorf("a credit from no object: %+v %+v", p.Content[1].Credit, p.Content[2].Credit)
	}
}

func TestStageItemACCarSiblingsAndArchiveJunk(t *testing.T) {
	base := t.TempDir()
	importDir := filepath.Join(base, "import")
	writeFiles(t, importDir, map[string]string{
		"pack/content/cars/base_car/data.acd":             "acd",
		"pack/content/cars/base_car/base_car.kn5":         "kn5-base",
		"pack/content/cars/base_car/sfx/base_car.bank":    "bank",
		"pack/content/cars/base_car/ui/badge.png":         "badge",
		"pack/content/cars/variant_lods/data/car.ini":     "[HEADER]",
		"pack/content/cars/variant_lods/data/lods.ini":    "[LOD_0]\nFILE=../base_car/base_car.kn5\n",
		"pack/content/cars/variant_parent/data.acd":       "acd",
		"pack/content/cars/variant_parent/ui/ui_car.json": `{"parent":"base_car"}`,
		"pack/content/cars/unrelated_car/data.acd":        "acd",
		"pack/content/cars/unrelated_car/other.kn5":       "kn5-other",
	})
	js := newJobs(importDir, t.TempDir(), nil, newToolchain(t.TempDir(), "linux", "amd64"))

	// 1. Folder staging: lods.ini variant co-stages base_car, not unrelated_car
	j1 := &job{log: newRingLog(64)}
	stagedLods, cleanup1, err := js.stageItem(context.Background(), j1, "pack", importItem{
		Path: "content/cars/variant_lods",
		Name: "variant_lods",
		Kind: kindACCar,
	})
	if err != nil {
		t.Fatalf("stage variant_lods from folder: %v", err)
	}
	stageRoot1 := filepath.Dir(stagedLods)
	if b, err := os.ReadFile(filepath.Join(stageRoot1, "base_car", "base_car.kn5")); err != nil || string(b) != "kn5-base" {
		t.Errorf("co-staged base_car.kn5 = %q (%v)", b, err)
	}
	if _, err := os.Stat(filepath.Join(stageRoot1, "unrelated_car")); err == nil {
		t.Error("unrelated_car was co-staged")
	}
	cleanup1()

	// 2. Folder staging: ui_car.json parent variant co-stages base_car sound bank & badge
	j2 := &job{log: newRingLog(64)}
	stagedParent, cleanup2, err := js.stageItem(context.Background(), j2, "pack", importItem{
		Path: "content/cars/variant_parent",
		Name: "variant_parent",
		Kind: kindACCar,
	})
	if err != nil {
		t.Fatalf("stage variant_parent from folder: %v", err)
	}
	stageRoot2 := filepath.Dir(stagedParent)
	if _, err := os.Stat(filepath.Join(stageRoot2, "base_car", "sfx", "base_car.bank")); err != nil {
		t.Errorf("co-staged parent sound bank missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stageRoot2, "base_car", "ui", "badge.png")); err != nil {
		t.Errorf("co-staged parent badge missing: %v", err)
	}
	cleanup2()

	// 3. Archive staging: co-stages sibling, excludes __MACOSX/.DS_Store/Thumbs.db, resolves duplicates with warnings
	writeFile(t, importDir, "pack.zip", zipFiles(t,
		zipFile{name: "content/cars/base_car/data.acd", content: "acd"},
		zipFile{name: "content/cars/base_car/base_car.kn5", content: "kn5-zip"},
		zipFile{name: "content/cars/base_car/.DS_Store", content: "junk"},
		zipFile{name: "content/cars/variant_lods/data/car.ini", content: "[HEADER]-first"},
		zipFile{name: "content/cars/variant_lods/data/car.ini", content: "[HEADER]-second"},
		zipFile{name: "content/cars/variant_lods/data/lods.ini", content: "[LOD_0]\nFILE=../base_car/base_car.kn5\n"},
		zipFile{name: "content/cars/variant_lods/Skin.dds", content: "upper"},
		zipFile{name: "content/cars/variant_lods/skin.dds", content: "lower"},
		zipFile{name: "content/cars/variant_lods/__MACOSX/._car.ini", content: "macjunk"},
		zipFile{name: "content/cars/variant_lods/.DS_Store", content: "dsjunk"},
		zipFile{name: "content/cars/variant_lods/Thumbs.db", content: "winjunk"},
		zipFile{name: "content/cars/unrelated_car/data.acd", content: "acd"},
		zipFile{name: "content/cars/unrelated_car/other.kn5", content: "kn5-other"},
	))
	j3 := &job{log: newRingLog(64)}
	stagedZip, cleanup3, err := js.stageItem(context.Background(), j3, "pack.zip", importItem{
		Path:      "content/cars/variant_lods",
		Name:      "variant_lods",
		Kind:      kindACCar,
		InArchive: true,
	})
	if err != nil {
		t.Fatalf("stage variant_lods from zip: %v", err)
	}
	defer cleanup3()
	stageRoot3 := filepath.Dir(stagedZip)
	if b, err := os.ReadFile(filepath.Join(stageRoot3, "base_car", "base_car.kn5")); err != nil || string(b) != "kn5-zip" {
		t.Errorf("zip co-staged base_car.kn5 = %q (%v)", b, err)
	}
	if _, err := os.Stat(filepath.Join(stageRoot3, "unrelated_car")); err == nil {
		t.Error("unrelated_car was co-staged from zip")
	}
	for _, junk := range []string{
		filepath.Join(stagedZip, "__MACOSX", "._car.ini"),
		filepath.Join(stagedZip, ".DS_Store"),
		filepath.Join(stagedZip, "Thumbs.db"),
		filepath.Join(stageRoot3, "base_car", ".DS_Store"),
	} {
		if _, err := os.Stat(junk); err == nil {
			t.Errorf("archive junk %s was written to disk", junk)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(stagedZip, "data", "car.ini")); string(b) != "[HEADER]-first" {
		t.Errorf("car.ini = %q, want first entry", b)
	}
	if b, _ := os.ReadFile(filepath.Join(stagedZip, "Skin.dds")); string(b) != "upper" {
		t.Errorf("Skin.dds = %q, want first entry", b)
	}
	if len(j3.status.Warnings) < 2 {
		t.Errorf("warnings = %v, want duplicate and case-collision warnings", j3.status.Warnings)
	}

	// 4. Symlink inside referenced sibling is rejected
	if err := os.Symlink(filepath.Join(importDir, "pack", "content", "cars", "unrelated_car", "other.kn5"), filepath.Join(importDir, "pack", "content", "cars", "base_car", "evil.kn5")); err == nil {
		j4 := &job{log: newRingLog(64)}
		if _, cleanup4, err := js.stageItem(context.Background(), j4, "pack", importItem{
			Path: "content/cars/variant_lods",
			Name: "variant_lods",
			Kind: kindACCar,
		}); !errors.Is(err, errLinkInImport) {
			if cleanup4 != nil {
				cleanup4()
			}
			t.Errorf("symlink in sibling: got %v, want errLinkInImport", err)
		}
	}
}
