package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// convert presses Convert and waits for the job's end
func convert(t *testing.T, s http.Handler, body string) *jobStatus {
	t.Helper()
	if w := call(s, http.MethodPost, convertPath, body); w.Code != http.StatusAccepted {
		t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
	}
	return waitJob(t, s)
}

// One car of a pack that can't be converted doesn't stop the others: they are ready, and the job tells which wasn't
// and why
func TestConvertPackCarriesOn(t *testing.T) {
	s, base := convertFixture(t)
	writeFiles(t, filepath.Join(base, "import"), map[string]string{
		"pack/content/cars/a_good/data.acd":     "acd",
		"pack/content/cars/a_good/a.kn5":        "kn5",
		"pack/content/cars/b_fail/data.acd":     "acd",
		"pack/content/cars/b_fail/b.kn5":        "kn5",
		"pack/content/cars/c_good/data.acd":     "acd",
		"pack/content/cars/c_good/c.kn5":        "kn5",
		"hopeless/content/cars/fail_1/data.acd": "acd",
		"hopeless/content/cars/fail_1/a.kn5":    "kn5",
		"hopeless/content/cars/fail_2/data.acd": "acd",
		"hopeless/content/cars/fail_2/b.kn5":    "kn5",
	})
	job := convert(t, s, `{"folder":"pack"}`)
	var ids []string
	for _, p := range job.Packages {
		ids = append(ids, p.ID)
	}
	if job.State != jobDone || !slices.Equal(ids, []string{"tests.a-good", "tests.c-good"}) {
		t.Fatalf("state %s, packages %v, error %q", job.State, ids, job.Error)
	}
	if len(job.Problems) != 2 || !strings.HasPrefix(job.Problems[0], "1 of the 3 couldn't be converted") ||
		!strings.HasPrefix(job.Problems[1], "b_fail: ") || !strings.Contains(job.Problems[1], "which isn't there") {
		t.Errorf("problems %q", job.Problems)
	}
	if job.Reason != "" || job.Summary != "converted 2 of the 3" {
		t.Errorf("reason %q, summary %q", job.Reason, job.Summary)
	}
	// Its warnings say whose they are
	for _, car := range []string{"a_good: ", "c_good: "} {
		if !slices.ContainsFunc(job.Warnings, func(w string) bool { return strings.HasPrefix(w, car+"the source has no preview") }) {
			t.Errorf("no warning of %s in %q", car, job.Warnings)
		}
	}

	job = convert(t, s, `{"folder":"hopeless"}`)
	if job.State != jobFailed || !strings.Contains(job.Error, "none of the 2 could be converted") || len(job.Problems) != 2 || len(job.Packages) != 0 {
		t.Errorf("state %s, error %q, problems %q", job.State, job.Error, job.Problems)
	}
}

// Cancelling a pack stops the whole pack, and leaves none of the copies behind
func TestConvertPackCancelled(t *testing.T) {
	s, base := convertFixture(t)
	writeFiles(t, filepath.Join(base, "import"), map[string]string{
		"pack/a_slow/data.acd": "acd", "pack/a_slow/a.kn5": "kn5",
		"pack/b_good/data.acd": "acd", "pack/b_good/b.kn5": "kn5",
	})
	if w := call(s, http.MethodPost, convertPath, `{"folder":"pack"}`); w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if st := s.imports.jobs.status(); slices.Contains(st.Log, "working") {
			break
		}
	}
	s.imports.jobs.cancelRunning()
	job := waitJob(t, s)
	if job.State != jobCancelled || len(job.Packages) != 0 {
		t.Errorf("state %s, packages %v", job.State, job.Packages)
	}
	left, _ := filepath.Glob(filepath.Join(base, "toolchain", "staging", "*"))
	if len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

// A car is converted where Assetto Corsa would have it, with the cars it uses files of (from its pack, or from another
// download) and the extension's files of its archive; the converter's temporary files are in the copy, which goes
func TestStageAroundCar(t *testing.T) {
	s, base := convertFixture(t)
	importDir := filepath.Join(base, "import")
	writeFiles(t, importDir, map[string]string{
		"pack/content/cars/evo/data.acd":            "acd",
		"pack/content/cars/evo/evo.kn5":             "kn5",
		"pack/content/cars/evo/needs.txt":           "Stock other_car missing_car ../../escape",
		"pack/content/cars/stock/stock.kn5":         "kn5",
		"pack/content/cars/unrelated/unrelated.kn5": "kn5",
		"pack/extension/config/cars/evo.ini":        "[X]",
		"pack/extension/textures/glass.dds":         "dds",
		"pack/extension/lua/app.lua":                "--",
	})
	writeFile(t, importDir, "other.zip", zipFiles(t, carFiles("content/cars/", "other_car")...))
	job := convert(t, s, `{"folder":"pack","item":"content/cars/evo"}`)
	if job.State != jobDone {
		t.Fatalf("%s %s", job.State, job.Error)
	}
	var beside []string
	for _, l := range job.Log {
		if f, ok := strings.CutPrefix(l, "beside "); ok {
			beside = append(beside, f)
		}
	}
	slices.Sort(beside)
	want := []string{
		"content/cars/Stock/stock.kn5",
		"content/cars/other_car/data.acd", "content/cars/other_car/other_car.kn5", "content/cars/other_car/ui/ui_car.json",
		"extension/config/cars/evo.ini", "extension/textures/glass.dds",
	}
	if !slices.Equal(beside, want) {
		t.Errorf("beside the car: %q\nwant %q", beside, want)
	}
	if len(grepLines(job.Log, "evo uses files of the car missing_car, which couldn't be brought along")) != 1 {
		t.Errorf("nothing said of missing_car: %q", job.Log)
	}
	if len(grepLines(job.Log, "temporary files in tmp")) != 1 {
		t.Error("the converter's temporary folder isn't the copy's")
	}
	if left, _ := filepath.Glob(filepath.Join(base, "toolchain", "staging", "*")); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

// A copy an earlier conversion couldn't remove (a program holds a file of it open) doesn't stop the next one
func TestStagingLeftover(t *testing.T) {
	s, base := convertFixture(t)
	old := filepath.Join(base, "toolchain", "staging", "i1", "held.kn5")
	writeFiles(t, base, map[string]string{"toolchain/staging/i1/held.kn5": "kn5"})
	f, err := os.Open(old)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if job := convert(t, s, `{"folder":"my_circuit"}`); job.State != jobDone {
		t.Errorf("%s %s", job.State, job.Error)
	}
}

// A panic in a job, or in a library reading a damaged archive, is that job's or that file's problem, never the
// launcher's end
func TestFaultsAreContained(t *testing.T) {
	s, _ := convertFixture(t)
	js := s.imports.jobs
	if _, err := js.start("test", "x", "", func(context.Context, *job) error { panic("boom") }); err != nil {
		t.Fatal(err)
	}
	job := waitJob(t, s)
	if job.State != jobFailed || !strings.Contains(job.Error, "fault of its own (boom)") || len(grepLines(job.Log, "panic: boom")) != 1 {
		t.Errorf("%s %q", job.State, job.Error)
	}
	// Free again
	if job := convert(t, s, `{"folder":"my_circuit"}`); job.State != jobDone {
		t.Errorf("after it: %s %s", job.State, job.Error)
	}

	// A damaged copy of one of the 7z library's own test archives (bodgit/sevenzip, BSD-3-Clause) that makes it divide by zero
	b, err := os.ReadFile(filepath.Join("testdata", "damaged-ppmd.7z"))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	writeFile(t, dir, "damaged.7z", b)
	writeFile(t, dir, "good.zip", zipFiles(t, carFiles("", "car")...))
	root, _ := os.OpenRoot(dir)
	defer root.Close()
	list, err := listImports(root, []string{kindACCar}, newArchiveScanner(dir, func() (string, error) { return t.TempDir(), nil }), time.Now().Add(10*time.Second))
	if err != nil || len(list) != 2 {
		t.Fatalf("%v %+v", err, list)
	}
	for _, e := range list {
		if e.Name == "damaged.7z" && (e.Scanning || len(e.Items) != 0) {
			t.Errorf("damaged.7z: %+v", e)
		}
		if e.Name == "good.zip" && len(e.Items) != 1 {
			t.Errorf("good.zip: %+v", e)
		}
	}
	a := openTestArchive(t, dir, "damaged.7z")
	out, _ := os.OpenRoot(t.TempDir())
	defer out.Close()
	w := newUnpackWriter(1<<20, func(int64) {}, func(string) {})
	err = a.unpack(context.Background(), out, func(m archiveMember) (string, bool) { return m.path, true }, w)
	if err == nil || errors.Is(err, errOwnFault) || !strings.Contains(err.Error(), "damaged") {
		t.Errorf("unpacking it: %v", err)
	}
}

func TestDiskFull(t *testing.T) {
	full := syscall.ENOSPC
	if runtime.GOOS == "windows" {
		full = syscall.Errno(112)
	}
	if err := errors.Join(errUnpackWrite, &os.PathError{Op: "write", Path: "car.kn5", Err: full}); !isDiskFull(err) {
		t.Errorf("%v isn't taken for a full disk", err)
	}
	if isDiskFull(errors.New("no space")) || isDiskFull(nil) || isDiskFull(syscall.ENOENT) {
		t.Error("something else is taken for a full disk")
	}
}

// An archive that names a file twice gives the later one, as unpacking it by hand does
func TestArchiveNamesAFileTwice(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "twice.zip", zipFiles(t,
		zipFile{name: "car/data.acd", content: "old data"}, zipFile{name: "car/car.kn5", content: "kn5"}, zipFile{name: "car/Data.acd", content: "new data"},
	))
	a := openTestArchive(t, dir, "twice.zip")
	out := t.TempDir()
	root, _ := os.OpenRoot(out)
	defer root.Close()
	var skipped []string
	w := newUnpackWriter(1<<20, func(int64) {}, func(what string) { skipped = append(skipped, what) })
	if err := a.unpack(context.Background(), root, func(m archiveMember) (string, bool) { return m.path, true }, w); err != nil {
		t.Fatal(err)
	}
	files, _ := os.ReadDir(filepath.Join(out, "car"))
	var data string
	for _, f := range files {
		if strings.EqualFold(f.Name(), "data.acd") {
			b, _ := os.ReadFile(filepath.Join(out, "car", f.Name()))
			data += string(b)
		}
	}
	if data != "new data" || len(files) != 2 || len(skipped) != 1 {
		t.Errorf("data %q, %d files, skipped %q", data, len(files), skipped)
	}
}

// Downloads players put here that hold no car or circuit the converter reads say what they are; a version of a car
// that keeps no model is one when that car is beside it
func TestDetectOddDownloads(t *testing.T) {
	dir := t.TempDir()
	parent := `{"name": "Evo", "parent": "Stock"}`
	writeFiles(t, dir, map[string]string{
		"rfactor/GameData/Vehicles/F4/F4.mas": "mas",
		"rfactor/rFm/F4.rfm":                  "rfm",
		"beam/vehicles/car/car.jbeam":         "{}",
		"already/author.car/mod.json":         `{"format": 1, "id": "author.car", "name": "Car"}`,
		"npm/mod.json":                        `{"name": "something else"}`,
		"sounds/car/sfx/car.bank":             "bank",
		"livery/redbull/ui_skin.json":         "{}",
		"lanes/ai/fast_lane.ai":               "ai",
		"installer/Setup.exe":                 "MZ",
		"versions/cars/evo/data.acd":          "acd",
		"versions/cars/evo/ui/ui_car.json":    parent,
		"versions/cars/stock/data.acd":        "acd",
		"versions/cars/stock/stock.kn5":       "kn5",
		"evo/data.acd":                        "acd",
		"evo/ui/ui_car.json":                  parent,
		"no_page/circuit/circuit.kn5":         "kn5",
		"no_page/circuit/ai/fast_lane.ai":     "ai",
		"no_page/circuit/data/surfaces.ini":   "[SURFACE_0]",
		"a/b/c/d/e/f/g/deep_car/data.acd":     "acd",
		"a/b/c/d/e/f/g/deep_car/deep_car.kn5": "kn5",
	})
	os.MkdirAll(filepath.Join(dir, "empty", "folder"), 0o755)
	root, _ := os.OpenRoot(dir)
	defer root.Close()
	list, err := listImports(root, []string{kindACCar, kindACTrack}, newArchiveScanner(dir, nil), time.Now().Add(5*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	says := map[string]string{
		"rfactor": "a mod for rFactor", "beam": "BeamNG.drive", "already": "LibreCorsa mod already", "npm": "", "sounds": "car's sounds",
		"livery": "liveries", "lanes": "none of its models", "installer": "never runs one", "empty": "It is empty",
		"evo": "a car's data but not its model",
	}
	items := map[string][]string{
		"versions": {"cars/evo", "cars/stock"}, "no_page": {"circuit"}, "a": {"b/c/d/e/f/g/deep_car"},
	}
	for _, e := range list {
		var got []string
		for _, it := range e.Items {
			got = append(got, it.Path)
		}
		slices.Sort(got)
		if want := items[e.Name]; !slices.Equal(got, want) {
			t.Errorf("%s: items %q, want %q", e.Name, got, want)
		}
		if want, ok := says[e.Name]; ok && ((want == "") != (e.Problem == "") || !strings.Contains(e.Problem, want)) {
			t.Errorf("%s says %q, want %q", e.Name, e.Problem, want)
		}
	}
	// An archive inside a download says what it is only when there is nothing to convert beside it
	pkg := zipFiles(t, zipFile{name: "mod.json", content: `{"format": 1, "id": "author.car", "name": "Car"}`})
	skins := zipFiles(t, zipFile{name: "red/ui_skin.json", content: "{}"})
	writeFile(t, dir, "bundle.zip", zipFiles(t, zipFile{name: "a skins.zip", content: string(skins)}, zipFile{name: "b mod.zip", content: string(pkg)}, zipFile{name: "car.blend", content: "BLENDER"}))
	writeFile(t, dir, "with_skins.zip", zipFiles(t, append(carFiles("", "gt_car"), zipFile{name: "skins.zip", content: string(skins)})...))
	for name, want := range map[string]string{"bundle.zip": alreadyAPackage, "with_skins.zip": ""} {
		e := detectImport(root, name, []string{kindACCar}, newArchiveScanner(dir, func() (string, error) { return os.MkdirTemp(t.TempDir(), "") }), time.Now().Add(5*time.Second))
		if e.Problem != want || (want == "") != (len(e.Items) == 1) {
			t.Errorf("%s: %q, %d items", name, e.Problem, len(e.Items))
		}
	}
	// Once its parent is an entry of the import folder too, the version is a car
	writeFiles(t, dir, map[string]string{"stock/data.acd": "acd", "stock/stock.kn5": "kn5"})
	e := detectImport(root, "evo", []string{kindACCar}, newArchiveScanner(dir, nil), time.Now().Add(5*time.Second))
	if e.Kind != kindACCar || !e.Available || e.Problem != "" {
		t.Errorf("evo beside stock: %+v", e)
	}
}

// A converter ended while it put a car in its package: the half-made folder goes, the installed one comes back
func TestSettleSwaps(t *testing.T) {
	mods := t.TempDir()
	writeFiles(t, mods, map[string]string{
		"j-doe.pack/mod.json":                  "{}",
		".j-doe.pack.gt-x.old/gt-x.glb":        "installed",
		".j-doe.pack.gt-x.new/gt-x.glb":        "half",
		".j-doe.pack.ring.old/track_data.json": "installed",
		"j-doe.pack/cars/done/done.glb":        "new",
		".j-doe.pack.done.old/done.glb":        "old",
		".gone.pack.car.old/car.glb":           "no package",
		".git/config":                          "someone else's",
		".mine.old/notes.txt":                  "someone else's",
	})
	// The launcher's start brings back what was installed, and leaves what an import under way may still need
	restoreSwaps(mods)
	for _, path := range []string{"j-doe.pack/cars/gt-x/gt-x.glb", "j-doe.pack/ring/track_data.json", ".j-doe.pack.gt-x.new/gt-x.glb", ".j-doe.pack.done.old/done.glb"} {
		if _, err := os.Lstat(filepath.Join(mods, filepath.FromSlash(path))); err != nil {
			t.Errorf("at the start: %v", err)
		}
	}
	settleSwaps(mods)
	for path, want := range map[string]string{
		"j-doe.pack/cars/gt-x/gt-x.glb":   "installed",
		"j-doe.pack/ring/track_data.json": "installed",
		"j-doe.pack/cars/done/done.glb":   "new",
		".gone.pack.car.old/car.glb":      "no package",
		".git/config":                     "someone else's",
		".mine.old/notes.txt":             "someone else's",
		".j-doe.pack.gt-x.old":            "",
		".j-doe.pack.gt-x.new":            "",
		".j-doe.pack.ring.old":            "",
		".j-doe.pack.done.old":            "",
	} {
		b, err := os.ReadFile(filepath.Join(mods, filepath.FromSlash(path)))
		if want == "" {
			if _, err := os.Lstat(filepath.Join(mods, path)); err == nil {
				t.Errorf("%s is still there", path)
			}
		} else if err != nil || string(b) != want {
			t.Errorf("%s: %q %v, want %q", path, b, err, want)
		}
	}
}
