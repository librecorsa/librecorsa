package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// optionsFixture is convertFixture with a converter that takes choices, its car importer at version 2
func optionsFixture(t *testing.T) (*server, string) {
	t.Helper()
	s, base := convertFixture(t)
	js := s.imports.jobs
	js.conv.Options = testOptions()
	js.records.path = filepath.Join(base, "imports.json")
	return s, base
}

func testOptions() *converterOptions {
	c := &converterOptions{Revisions: map[string]int{kindACCar: 2}}
	c.Car.Classes = []choice{{ID: "gt3", Title: "GT"}}
	c.Car.Bases = []choice{{ID: "amg-gt3", Title: "AMG GT3"}}
	c.Car.Sounds = []choice{{ID: "lc26", Title: "LC26"}}
	c.Car.Fixes = []string{"brake-balance", "idle"}
	return c
}

func TestImportOptionsAreAmongTheConvertersOwn(t *testing.T) {
	c := testOptions()
	good := []importOptions{
		{},
		{Class: "gt3", Base: "amg-gt3", Physics: physicsKeep, SkipFixes: []string{"idle"}, Skins: []string{"00_red", "Синий #7"}, Sound: "lc26"},
		{Physics: physicsBase, SkipFixes: []string{allFixes}},
	}
	for _, o := range good {
		if err := o.check(c); err != nil {
			t.Errorf("%+v: %v", o, err)
		}
	}
	bad := []importOptions{
		{Class: "--out"}, {Class: "gt4"}, {Base: "amg-gt3 --out x"}, {Sound: "nothing"}, {Physics: "own"},
		{SkipFixes: []string{"engine"}}, {SkipFixes: []string{"idle", "idle", "idle", "idle"}},
		{Skins: []string{"a,b"}}, {Skins: []string{"../x"}}, {Skins: []string{""}}, {Skins: []string{" a"}}, {Skins: []string{"a\nb"}},
		{Skins: slices.Repeat([]string{"a"}, maxSkins+1)},
	}
	for _, o := range bad {
		if o.check(c) == nil {
			t.Errorf("%+v passes", o)
		}
	}
	if (importOptions{Class: "gt3"}).check(nil) == nil {
		t.Error("a converter without choices takes one")
	}
	all := good[1].flags(kindACCar)
	want := []string{"--class=gt3", "--base=amg-gt3", "--keep-physics", "--skip-fixes=idle", "--skins=00_red,Синий #7", "--sound=lc26"}
	if !slices.Equal(all, want) {
		t.Errorf("flags %q", all)
	}
	if got := good[2].flags(kindACCar); !slices.Equal(got, []string{"--no-physics", "--skip-fixes=all"}) {
		t.Errorf("flags %q", got)
	}
	if got := (importOptions{}).flags(kindACCar); len(got) != 0 {
		t.Errorf("no choice gives %q", got)
	}
	if got := good[1].flags(kindACTrack); len(got) != 0 {
		t.Errorf("a circuit gets %q", got)
	}
}

func TestConvertWithOptions(t *testing.T) {
	s, base := optionsFixture(t)
	refused := []string{
		`{"folder":"two_cars","item":"content/cars/car_a","options":{"class":"gt4"}}`,
		`{"folder":"two_cars","item":"content/cars/car_a","options":{"skins":["a,--out"]}}`,
		// One car's choices for a pack, or for a circuit
		`{"folder":"two_cars","options":{"class":"gt3"}}`,
		`{"folder":"my_circuit","options":{"base":"amg-gt3"}}`,
		`{"folder":"two_cars","options":{"argv":["x"]}}`,
	}
	for _, body := range refused {
		if w := call(s, http.MethodPost, convertPath, body); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
	w := call(s, http.MethodPost, convertPath, `{"folder":"two_cars","item":"content/cars/car_a","options":{"class":"gt3","skipFixes":["all"]}}`)
	if w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st := waitJob(t, s)
	if st.State != jobDone || !slices.Contains(st.Log, "options --class=gt3 --skip-fixes=all") {
		t.Errorf("%s %v", st.State, st.Log)
	}
	if st.Options == nil || st.Options.Class != "gt3" {
		t.Errorf("options %+v", st.Options)
	}
	if len(st.Fixes) != 1 || st.Fixes[0].Kind != "idle" || st.Fixes[0].To != "1000 rpm" || st.Fixes[0].Name != "" {
		t.Errorf("fixes %+v", st.Fixes)
	}
	if len(st.Offers) != 1 || st.Offers[0] != (jobOffer{Folder: "two_cars", Item: "content/cars/car_a", Name: "car_a"}) {
		t.Errorf("offers %+v", st.Offers)
	}
	// Remembered beside the launcher's own files, and never in the package, whose hash online rooms compare
	var kept struct{ Packages map[string]importRecord }
	b, err := os.ReadFile(filepath.Join(base, "imports.json"))
	if err != nil || json.Unmarshal(b, &kept) != nil {
		t.Fatalf("records: %v %s", err, b)
	}
	rec := kept.Packages["tests.car-a"]
	if rec.Kind != kindACCar || rec.Folder != "two_cars" || rec.Item != "content/cars/car_a" || rec.Revision != 2 || rec.Options.Class != "gt3" {
		t.Errorf("record %+v", rec)
	}
	files, _ := os.ReadDir(filepath.Join(base, "mods", "tests.car-a"))
	if len(files) != 1 {
		t.Errorf("the package holds %v", files)
	}
	// A pack takes the fixes, each said for its car
	if w := call(s, http.MethodPost, convertPath, `{"folder":"two_cars","options":{"skipFixes":["idle"]}}`); w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st = waitJob(t, s)
	if len(st.Fixes) != 2 || st.Fixes[0].Name != "car_a" || st.Fixes[1].Name != "car_b" {
		t.Errorf("a pack's fixes %+v", st.Fixes)
	}
}

func TestInspect(t *testing.T) {
	s, base := optionsFixture(t)
	for body, code := range map[string]int{
		`{"folder":"my_circuit"}`: http.StatusUnprocessableEntity, // a Blender circuit has no check
		`{"folder":"../mods"}`:    http.StatusBadRequest,
		`{"folder":"two_cars","item":"content/cars/car_a","options":{"base":"x"}}`: http.StatusBadRequest,
	} {
		if w := call(s, http.MethodPost, inspectPath, body); w.Code != code {
			t.Errorf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
	if w := call(s, http.MethodPost, inspectPath, `{"folder":"two_cars","item":"content/cars/car_a"}`, "-Cookie"); w.Code != http.StatusForbidden {
		t.Errorf("without the session: %d", w.Code)
	}
	w := call(s, http.MethodPost, inspectPath, `{"folder":"two_cars","item":"content/cars/car_a","options":{"class":"gt3"}}`)
	if w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st := waitJob(t, s)
	if st.Type != "inspect" || st.State != jobDone || st.Car == nil {
		t.Fatalf("%+v", st)
	}
	if st.Car.Base.Title != "AMG GT3" || !slices.Equal(st.Car.Liveries, []string{"red", "blue"}) || !st.Car.Keepable {
		t.Errorf("car %+v", st.Car)
	}
	if !slices.Contains(st.Log, "inspecting car_a with --lap --class=gt3") {
		t.Errorf("log %v", st.Log)
	}
	if len(st.Packages) != 0 {
		t.Errorf("packages %+v", st.Packages)
	}
	if left, _ := os.ReadDir(filepath.Join(base, "mods")); slices.ContainsFunc(left, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), "tests.") }) {
		t.Error("the check wrote a package")
	}
	// What is found out of a car with many liveries is a line longer than the log keeps
	writeFiles(t, filepath.Join(base, "import"), map[string]string{
		"painted/content/cars/many_liveries/data.acd":          "acd",
		"painted/content/cars/many_liveries/many_liveries.kn5": "kn5",
	})
	if w := call(s, http.MethodPost, inspectPath, `{"folder":"painted","item":"content/cars/many_liveries"}`); w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st = waitJob(t, s)
	if st.State != jobDone || st.Car == nil || len(st.Car.Liveries) != maxSkins {
		t.Errorf("many liveries: %s, car %+v", st.State, st.Car)
	}
	if long := slices.IndexFunc(st.Log, func(l string) bool { return len(l) > maxLogLine+len("…") }); long >= 0 {
		t.Errorf("a line of %d bytes in the log", len(st.Log[long]))
	}
}

func TestUpdateOlderMods(t *testing.T) {
	s, base := optionsFixture(t)
	js := s.imports.jobs
	mods := filepath.Join(base, "mods")
	carMod := func(id, name string) string {
		return `{"format":1,"id":"` + id + `","name":"` + name + `","version":"1.0.0","cars":[{"id":"c","title":"` + name + `"}]}`
	}
	writeFiles(t, mods, map[string]string{
		// Converted before the launcher kept records: by the folder it came from
		"tests.car-a/mod.json":          carMod("tests.car-a", "Car A"),
		"tests.car-a/imported-from.txt": "Car_A\n",
		// Its download is gone
		"tests.gone/mod.json":          carMod("tests.gone", "Gone"),
		"tests.gone/imported-from.txt": "gone_car\n",
		// A mod made for the game, and a circuit, whose importer hasn't moved on
		"tests.own/mod.json":           carMod("tests.own", "Own"),
		"tests.ring/mod.json":          `{"format":1,"id":"tests.ring","name":"Ring","version":"1.0.0","tracks":[{"id":"r","name":"Ring"}]}`,
		"tests.ring/imported-from.txt": "my_circuit\n",
	})
	list := func() []olderPackage {
		var got struct {
			Older []olderPackage `json:"older"`
		}
		json.Unmarshal(call(s, http.MethodGet, importsPath, "").Body.Bytes(), &got)
		return got.Older
	}
	got := list()
	if len(got) != 2 || got[0].Package != "tests.car-a" || !got[0].Found || got[1].Package != "tests.gone" || got[1].Found {
		t.Fatalf("older %+v", got)
	}
	if w := call(s, http.MethodPost, updateModsPath, `{"packages":["tests.gone"]}`); w.Code != http.StatusBadRequest || decode[statusAnswer](t, w).Code != "nothing-to-update" {
		t.Errorf("one without its download: %d %s", w.Code, w.Body.String())
	}
	if w := call(s, http.MethodPost, updateModsPath, `{}`); w.Code != http.StatusAccepted {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	st := waitJob(t, s)
	if st.State != jobDone || !st.Update || len(st.Packages) != 1 || st.Packages[0].ID != "tests.car-a" {
		t.Errorf("%+v", st)
	}
	if got := list(); len(got) != 1 || got[0].Package != "tests.gone" {
		t.Errorf("after the update %+v", got)
	}
	// One made by an older importer with choices is made again with them, less those the converter dropped
	js.records.put([]string{"tests.car-a"}, importRecord{Kind: kindACCar, Folder: "two_cars", Item: "content/cars/car_b", Revision: 1, Options: importOptions{Class: "gt3"}}, func(string) bool { return true })
	call(s, http.MethodPost, updateModsPath, `{"packages":["tests.car-a"]}`)
	if st = waitJob(t, s); !slices.Contains(st.Log, "options --class=gt3") {
		t.Errorf("its choices are lost: %v", st.Log)
	}
	js.records.put([]string{"tests.car-a"}, importRecord{Kind: kindACCar, Folder: "two_cars", Item: "content/cars/car_a", Revision: 1, Options: importOptions{Base: "a-base-long-gone"}}, func(string) bool { return true })
	call(s, http.MethodPost, updateModsPath, `{"packages":["tests.car-a"]}`)
	if st = waitJob(t, s); st.State != jobDone || slices.ContainsFunc(st.Log, func(l string) bool { return strings.HasPrefix(l, "options --base") }) {
		t.Errorf("%s %v", st.State, st.Log)
	}
	// A converter that names no versions offers none
	js.conv.Options = nil
	if got := list(); len(got) != 0 {
		t.Errorf("without versions %+v", got)
	}
}

func TestImportRecordsOutliveABadFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "imports.json")
	for _, bad := range []string{"", "{", `{"format":9,"packages":{"a.b":{"kind":"ac-car"}}}`, `{"format":1,"packages":{"../x":{"kind":"ac-car"}}}`} {
		if err := os.WriteFile(file, []byte(bad), 0o644); err != nil {
			t.Fatal(err)
		}
		r := &importRecords{path: file}
		r.put([]string{"a.car"}, importRecord{Kind: kindACCar, Revision: 2}, func(string) bool { return true })
		again := &importRecords{path: file}
		again.mu.Lock()
		again.load()
		if len(again.byID) != 1 || again.byID["a.car"].Revision != 2 {
			t.Errorf("after %q: %+v", bad, again.byID)
		}
		again.mu.Unlock()
	}
}
