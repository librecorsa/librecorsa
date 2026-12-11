package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// dataAPIFixture is a launcher with the data folder's API on the fixture's folders
func dataAPIFixture(t *testing.T) (*server, *dataFolders, dataFixture) {
	t.Helper()
	s, a, _ := appFixture(t)
	f := newDataFixture(t)
	d := newDataFolders(f.place, f.cfg, sourceDefault, dataChoice{})
	d.dialog = true
	a.data = d
	return s, d, f
}

func TestDataFolderAPI(t *testing.T) {
	s, d, f := dataAPIFixture(t)
	w := call(s, http.MethodGet, dataFolderPath, "")
	info := decode[dataFolderInfo](t, w)
	if w.Code != http.StatusOK || info.Dir != f.cfg || info.Source != sourceDefault || info.Fixed || info.Size == 0 || !info.Dialog {
		t.Fatalf("%d %+v", w.Code, info)
	}
	// The dialog's folder, checked; cancelled; none on this system
	drive := filepath.Join(f.base, "D")
	os.MkdirAll(drive, 0o755)
	d.pick = func(string) (string, error) { return drive, nil }
	w = call(s, http.MethodPost, dataPickPath, "{}")
	picked := decode[struct{ Check dataCheck }](t, w)
	if w.Code != http.StatusOK || picked.Check.Dir != filepath.Join(drive, "LibreCorsa") || !picked.Check.CanMove {
		t.Errorf("pick: %d %s", w.Code, w.Body)
	}
	d.pick = func(string) (string, error) { return "", nil }
	if w := call(s, http.MethodPost, dataPickPath, "{}"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"cancelled":true`) {
		t.Errorf("cancel: %d %s", w.Code, w.Body)
	}
	d.pick = func(string) (string, error) { return "", errNoDialog }
	if w := call(s, http.MethodPost, dataPickPath, "{}"); w.Code != http.StatusNotFound || decode[map[string]string](t, w)["code"] != "no-dialog" {
		t.Errorf("no dialog: %d %s", w.Code, w.Body)
	}
	// A typed folder
	if w := call(s, http.MethodPost, dataCheckPath, `{"dir":"relative"}`); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "not-absolute") {
		t.Errorf("check: %d %s", w.Code, w.Body)
	}
	// Changes refused: a bad mode, a folder that can't take it, without the session, while busy, with --data
	body := func(dir, mode string) string {
		return `{"dir":` + jsonString(dir) + `,"mode":"` + mode + `"}`
	}
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "copy")); w.Code != http.StatusBadRequest {
		t.Errorf("bad mode: %d", w.Code)
	}
	if w := call(s, http.MethodPost, dataFolderPath, body(f.cfg, "move")); w.Code != http.StatusBadRequest || decode[map[string]string](t, w)["code"] != "same" {
		t.Errorf("same folder: %d %s", w.Code, w.Body)
	}
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "move"), "-Cookie"); w.Code != http.StatusForbidden {
		t.Errorf("no session: %d", w.Code)
	}
	d.busy = func() bool { return true }
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "move")); w.Code != http.StatusConflict {
		t.Errorf("busy: %d", w.Code)
	}
	d.busy = nil
	d.source = sourceFlag
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "move")); w.Code != http.StatusConflict || decode[map[string]string](t, w)["code"] != "fixed" {
		t.Errorf("--data: %d %s", w.Code, w.Body)
	}
	d.source = sourceDefault
	select {
	case <-d.restartRequested():
		t.Fatal("a refused change asked for a restart")
	default:
	}
	// Taken: saved for the next start, which this one is asked for
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "move")); w.Code != http.StatusAccepted {
		t.Fatalf("change: %d %s", w.Code, w.Body)
	}
	select {
	case <-d.restartRequested():
	default:
		t.Error("no restart asked for")
	}
	c, _ := readDataChoice(f.cfg)
	if c.Dir != "" || c.Pending == nil || c.Pending.Dir != filepath.Join(drive, "LibreCorsa") || !c.Pending.Move {
		t.Errorf("saved %+v", c)
	}
	if w := call(s, http.MethodPost, dataFolderPath, body(drive, "switch")); w.Code != http.StatusConflict {
		t.Errorf("a second change: %d", w.Code)
	}
	// Nothing moved yet: that is the next start's
	if !isDir(filepath.Join(f.cfg, "browser")) {
		t.Error("the data moved under the running launcher")
	}
}

func jsonString(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}
