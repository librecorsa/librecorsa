package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
)

// The data folder's API (datafolder.go), for Settings > Profile and data > Data in the game, with the app's checks
// (appapi.go):
//
//	GET  /__launcher/data-folder         where the data is, how big, and any change waiting
//	POST /__launcher/data-folder/pick    the system's folder dialog: the folder picked, checked (dataCheck)
//	POST /__launcher/data-folder/check   { "dir": "<path>" }: a folder typed in, checked
//	POST /__launcher/data-folder         { "dir": "<path>", "mode": "move" | "switch" }: use it from now on; the
//	                                     launcher ends the browser and starts again on it
//
// Refusals carry a code the game says in its own words: "fixed" (--data was given), "busy" (a conversion, download
// or update runs, or a change is under way), "no-dialog" (no folder dialog: the game asks for a path), and a check's
// problem ("same", "nested", "launcher", "not-writable", "not-empty", "has-data", "no-space", …) with its message.

const (
	dataFolderPath = identityPath + "/data-folder"
	dataPickPath   = dataFolderPath + "/pick"
	dataCheckPath  = dataFolderPath + "/check"
)

// dataFolders answers these paths for one launcher
type dataFolders struct {
	place  dataPlace
	cfg    string
	source dataSource
	// pending and lastError are the saved choice's, as this launcher started
	pending   *pendingData
	lastError string
	// pick shows the folder dialog (a variable so the tests can pick); dialog says one can be shown
	pick   func(start string) (string, error)
	dialog bool
	// busy says a conversion, download or update's install runs
	busy func() bool
	// profile is the browser profile the game opened in ("" none: the system's browser, or not opened)
	profile func() string

	picking   sync.Mutex
	mu        sync.Mutex
	requested bool
	restart   chan struct{}
}

func newDataFolders(place dataPlace, cfg string, source dataSource, choice dataChoice) *dataFolders {
	return &dataFolders{
		place: place, cfg: cfg, source: source, pending: choice.Pending, lastError: choice.LastError,
		pick: pickFolder, dialog: folderDialogAvailable(), profile: func() string { return "" },
		restart: make(chan struct{}),
	}
}

// restartRequested is closed once the player changed the data folder: the launcher ends the browser and starts again
func (d *dataFolders) restartRequested() <-chan struct{} { return d.restart }

type dataFolderInfo struct {
	Dir        string     `json:"dir"`
	DefaultDir string     `json:"defaultDir"`
	Source     dataSource `json:"source"`
	// Fixed: --data was given, so the folder can't be changed here
	Fixed bool `json:"fixed"`
	// Size is what a move would copy (the profile and the site's files)
	Size int64 `json:"size"`
	// Profile is the browser profile in use; ProfileHere whether it is in the data folder (a Snap or Flatpak browser
	// keeps it in its own folder, and the system's browser its own profile, which don't move)
	Profile     string       `json:"profile"`
	ProfileHere bool         `json:"profileHere"`
	Pending     *pendingData `json:"pending,omitempty"`
	LastError   string       `json:"lastError,omitempty"`
	// Dialog: the system's folder dialog can be shown (else the game asks for a path)
	Dialog bool `json:"dialog"`
}

func (d *dataFolders) info() dataFolderInfo {
	var size int64
	for _, p := range d.place.owned {
		if p != partToolchain {
			size += dataSize(filepath.Join(d.place.current, p))
		}
	}
	profile := d.profile()
	return dataFolderInfo{
		Dir: d.place.current, DefaultDir: d.place.defaultRoot, Source: d.source, Fixed: d.source == sourceFlag,
		Size: size, Profile: profile, ProfileHere: profile != "" && isWithin(profile, d.place.current),
		Pending: d.pending, LastError: d.lastError, Dialog: d.dialog,
	}
}

func (d *dataFolders) serve(w http.ResponseWriter, r *http.Request, p string) {
	switch {
	case p == dataFolderPath && r.Method == http.MethodGet:
		writeAPI(w, http.StatusOK, d.info())
	case p == dataPickPath:
		if !readJSONBody(w, r, nil) {
			return
		}
		if !d.picking.TryLock() {
			writeAPIError(w, http.StatusConflict, "busy", "the folder dialog is open already")
			return
		}
		defer d.picking.Unlock()
		picked, err := d.pick(nearestExisting(filepath.Dir(d.place.current)))
		switch {
		case errors.Is(err, errNoDialog):
			writeAPIError(w, http.StatusNotFound, "no-dialog", err.Error())
		case err != nil:
			fmt.Fprintf(os.Stderr, "The folder dialog failed: %v\n", err)
			writeAPIError(w, http.StatusInternalServerError, "dialog-failed", err.Error())
		case picked == "":
			writeAPI(w, http.StatusOK, map[string]any{"cancelled": true})
		default:
			writeAPI(w, http.StatusOK, map[string]any{"check": d.place.check(picked)})
		}
	case p == dataCheckPath:
		var body struct {
			Dir string `json:"dir"`
		}
		if !readJSONBody(w, r, &body) {
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"check": d.place.check(body.Dir)})
	case p == dataFolderPath:
		var body struct {
			Dir  string `json:"dir"`
			Mode string `json:"mode"`
		}
		if !readJSONBody(w, r, &body) {
			return
		}
		if body.Mode != "move" && body.Mode != "switch" {
			writeAPIError(w, http.StatusBadRequest, "body", `mode is "move" or "switch"`)
			return
		}
		d.change(w, body.Dir, body.Mode == "move")
	}
}

// change saves the change and asks the launcher to start again on it
func (d *dataFolders) change(w http.ResponseWriter, dir string, move bool) {
	if d.source == sourceFlag {
		writeAPIError(w, http.StatusConflict, "fixed", "LibreCorsa was started with --data, which sets the data folder")
		return
	}
	if d.busy != nil && d.busy() {
		writeAPIError(w, http.StatusConflict, "busy", errBusy.Error())
		return
	}
	c := d.place.check(dir)
	if c.Problem != "" {
		writeAPIError(w, http.StatusBadRequest, c.Problem, c.Message)
		return
	}
	if move && !c.CanMove {
		writeAPIError(w, http.StatusBadRequest, c.MoveProblem, c.MoveMessage)
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.requested {
		writeAPIError(w, http.StatusConflict, "busy", "LibreCorsa is changing its data folder already")
		return
	}
	choice := dataChoice{Dir: choiceFor(d.place.current, d.place.defaultRoot), Pending: &pendingData{Dir: c.Dir, Move: move}}
	if err := writeDataChoice(d.cfg, choice); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "save-failed", err.Error())
		return
	}
	d.requested = true
	d.pending = choice.Pending
	fmt.Printf("The data folder changes to %s (move: %v): starting again\n", c.Dir, move)
	writeAPI(w, http.StatusAccepted, map[string]any{"restarting": true, "dir": c.Dir})
	close(d.restart)
}
