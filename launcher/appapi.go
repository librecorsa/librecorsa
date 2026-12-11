package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
)

// The launcher's API for the app around the game, beside the import folder's (api.go), with the same checks:
//
//	POST /__launcher/open-folder      { "folder": "mods" | "import" }: open it in Finder, Explorer or the file manager
//	POST /__launcher/alive            { "page": "<id>", "closing": false }: a page of the game is open (lifetime.go)
//	GET  /__launcher/update           the update's state (update.go)
//	POST /__launcher/update/restart   put the downloaded update in place and start it, keeping the game's window
//	GET  /__launcher/steam            whether Steam is there, and LibreCorsa in its library (steam.go)
//	POST /__launcher/steam            add LibreCorsa to Steam, or bring its entry and art up to date
//	…/data-folder                     where the launcher keeps its data, and moving it (dataapi.go)
//
// The alive call alone doesn't need the session: any window of the game keeps the launcher running, even one opened
// by typing the address (it still needs the header, the Origin and a same-origin fetch, so no other site can).

const (
	openFolderPath = identityPath + "/open-folder"
	alivePath      = identityPath + "/alive"
	updatePath     = identityPath + "/update"
	restartPath    = identityPath + "/update/restart"
	steamPath      = identityPath + "/steam"
)

// appMethods are the methods each of these paths takes
var appMethods = map[string]string{
	openFolderPath: "POST",
	alivePath:      "POST",
	updatePath:     "GET",
	restartPath:    "POST",
	steamPath:      "GET, POST",
	dataFolderPath: "GET, POST",
	dataPickPath:   "POST",
	dataCheckPath:  "POST",
}

// isAppPath reports whether p is one of these paths
func isAppPath(p string) bool {
	_, ok := appMethods[p]
	return ok
}

// appAPI answers these paths for one launcher
type appAPI struct {
	// folders are the ones the game may have opened, by name
	folders map[string]string
	life    *lifetime
	updates *updater
	// busy says a conversion or download runs (an update waits for it)
	busy func() bool
	// open opens a folder in the system's file manager (a variable so the tests can see what is opened)
	open func(dir string) error
	// steam adds the launcher to Steam (nil: never, as a server in a test)
	steam *steam
	// addingToSteam: one add at a time
	addingToSteam sync.Mutex
	// data is the data folder's API (nil: none, as a server in a test)
	data *dataFolders
}

// enableApp turns these paths on (they live beside the import folder's API, so a server without it has none)
func (s *server) enableApp(a *appAPI) {
	if s.imports != nil {
		s.imports.app = a
	}
}

func (a *appAPI) serve(w http.ResponseWriter, r *http.Request, p string) {
	switch p {
	case openFolderPath:
		var body struct {
			Folder string `json:"folder"`
		}
		if !readJSONBody(w, r, &body) {
			return
		}
		dir, ok := a.folders[body.Folder]
		if !ok {
			writeAPIError(w, http.StatusBadRequest, "bad-folder", "no such folder")
			return
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "open-failed", err.Error())
			return
		}
		if err := a.open(dir); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "open-failed", err.Error())
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"opened": dir})
	case alivePath:
		var body struct {
			Page    string `json:"page"`
			Closing bool   `json:"closing"`
		}
		if !readJSONBody(w, r, &body) {
			return
		}
		if !pageIDPattern.MatchString(body.Page) {
			writeAPIError(w, http.StatusBadRequest, "body", "page is not a page's id")
			return
		}
		if a.life != nil {
			a.life.beat(body.Page, body.Closing)
		}
		w.WriteHeader(http.StatusNoContent)
	case updatePath:
		writeAPI(w, http.StatusOK, a.updates.info())
	case restartPath:
		if !readJSONBody(w, r, nil) {
			return
		}
		if a.busy != nil && a.busy() {
			writeAPIError(w, http.StatusConflict, "busy", errBusy.Error())
			return
		}
		if a.updates.pending() == nil {
			writeAPIError(w, http.StatusConflict, "not-ready", "no update is ready to install")
			return
		}
		a.updates.requestRestart()
		writeAPI(w, http.StatusAccepted, map[string]any{"restarting": true})
	case steamPath:
		a.serveSteam(w, r)
	case dataFolderPath, dataPickPath, dataCheckPath:
		if a.data == nil {
			writeAPIError(w, http.StatusNotFound, "not-found", "not here")
			return
		}
		a.data.serve(w, r, p)
	}
}

// serveSteam answers whether LibreCorsa is in Steam (GET) and adds it (POST), each refusal with a code the game
// says in its own words: "steam-running" (quit Steam first), "no-steam", "unavailable" (a clone, or a macOS app run
// from where it was downloaded), "busy", "steam-failed" (with what went wrong)
func (a *appAPI) serveSteam(w http.ResponseWriter, r *http.Request) {
	if a.steam == nil {
		writeAPIError(w, http.StatusNotFound, "not-found", "not here")
		return
	}
	if r.Method == http.MethodGet {
		writeAPI(w, http.StatusOK, a.steam.status())
		return
	}
	if !readJSONBody(w, r, nil) {
		return
	}
	if !a.addingToSteam.TryLock() {
		writeAPIError(w, http.StatusConflict, "busy", "LibreCorsa is already being added to Steam")
		return
	}
	defer a.addingToSteam.Unlock()
	res, err := a.steam.add()
	switch {
	case err == nil:
		writeAPI(w, http.StatusOK, res)
	case errors.Is(err, errSteamRunning):
		writeAPIError(w, http.StatusConflict, "steam-running", err.Error())
	case errors.Is(err, errSteamNotFound):
		writeAPIError(w, http.StatusNotFound, "no-steam", err.Error())
	case errors.Is(err, errSteamUnavailable):
		writeAPIError(w, http.StatusConflict, "unavailable", err.Error())
	default:
		fmt.Fprintf(os.Stderr, "Couldn't add LibreCorsa to Steam: %v\n", err)
		writeAPIError(w, http.StatusInternalServerError, "steam-failed", err.Error())
	}
}

// openFolder opens dir in the system's file manager. The folder is an argument of its own, never through a shell.
func openFolder(dir string) error {
	name, args, err := openFolderCommand(runtime.GOOS, dir, os.Getenv, exec.LookPath)
	if err != nil {
		return err
	}
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	// Explorer answers 1 even when it opened the folder: only a failure to start counts
	go cmd.Wait()
	return nil
}

// openFolderCommand is the program that opens a folder on goos
func openFolderCommand(goos, dir string, getenv func(string) string, lookPath func(string) (string, error)) (string, []string, error) {
	switch goos {
	case "darwin":
		return "/usr/bin/open", []string{dir}, nil
	case "windows":
		root := getenv("SystemRoot")
		if root == "" {
			root = `C:\Windows`
		}
		return filepath.Join(root, "explorer.exe"), []string{dir}, nil
	default:
		p, err := lookPath("xdg-open")
		if err != nil {
			return "", nil, fmt.Errorf("no xdg-open to open %s with", dir)
		}
		return p, []string{dir}, nil
	}
}
